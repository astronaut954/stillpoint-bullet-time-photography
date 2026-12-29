"""Teste automático do Stillpoint no Linux: o app de verdade (StillpointHost, sem janela), a página de verdade num
Chromium sem tela, câmeras simuladas e um Lightroom de mentira (fake_lightroom.py) pelos arquivos do plugin.
Confere o que o Stillpoint faz com o que vem do Lightroom: etiquetas In Lightroom e Edited n / m, selos LR, lixeira,
⌘Z / ⌘⇧Z (inclusive rápidos), restaurar, Cancel editing, edição tirada.

    cmake -S tests/host -B build/host-test -DCMAKE_BUILD_TYPE=Release && cmake --build build/host-test -j
    python3 tests/host/run_tests.py [nome-do-cenário ...]

Relatório em build/host-test/report.txt (e capturas de tela de cada falha ao lado).
"""
from PIL import Image
import json
import re
import os
import shutil
import subprocess
import sys
import tempfile
import time
import traceback

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
BUILD = os.path.join(ROOT, "build", "host-test")
sys.path.insert(0, HERE)
from fake_lightroom import FakeLightroom  # noqa: E402

PORT = 8765 + (os.getpid() % 200)
PROJECT = "TestProject"

report, passed, failed = [], 0, 0


def line(text):
    report.append(text)
    print(text, flush=True)


def rig_ratio(t, label):
    """Passo 3 do Align cameras: escolhe a proporção das sessões novas (bloco New sessions)."""
    t.js("(l) => { const b = [...document.querySelectorAll('#alignNewSessions .export-row:not(#alignNewRes) .segmented:not(.orient-seg) button')].find((x) => x.textContent.trim() === l); if (b) b.click(); }", label)
    time.sleep(1.2)


def _box_ready(t, sel, wait=40):
    # (espera o elemento ter tamanho na tela: com a máquina de testes lenta, ele às vezes ainda não estava lá)
    t.wait(lambda: t.js("(q) => { const e = document.querySelector(q); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }", sel), wait, 0.1)
    # (a caixa lida no mesmo instante, pela página: entre a espera e a leitura o elemento às vezes era refeito, e o
    # bounding_box do Playwright voltava vazio; falhava só na rodada completa, com a máquina cheia)
    for _ in range(50):
        box = t.js("(q) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null; }", sel)
        if box: return box
        time.sleep(0.1)
    return t.page.locator(sel).first.bounding_box()


def rig_state(t):
    return t.js("""() => ({ seg: [...document.querySelectorAll('#alignNewSessions .export-row:not(#alignNewRes) .segmented:not(.orient-seg) button')].map((b) => b.textContent + (b.classList.contains('on') ? '*' : '') + (b.disabled ? '-' : '')).join(' '),
      orient: [...document.querySelectorAll('#alignNewSessions .orient-seg button')].map((b) => (b.classList.contains('on') ? '*' : '.') + (b.disabled ? '-' : '')).join(' '),
      mixed: (document.getElementById('csAlignMixed') || { dataset: {} }).dataset.itip || '', keeps: (document.getElementById('alignKeeps') || {}).textContent || '',
      save: [...document.querySelectorAll('#csAlign button')].filter((b) => /^Save/.test(b.textContent.trim())).map((b) => b.textContent.trim() + (b.disabled ? '-' : '')).join(),
      canvas: (document.querySelector('#csAlignMain .align-cf') || {}).textContent || '', title: (document.querySelector('#alignNewSessions h3') || {}).textContent || '' })""")


def align_open(t):
    """Abre o Align cameras pelo botão da janela principal (painel Cameras); com o Camera settings aberto, fecha-o
    antes (o Test shot não tem mais o botão); com alinhamento guardado, confirma na janela de aviso."""
    if t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden')"):
        t.js("() => document.getElementById('csDone').click()")
        time.sleep(0.5)
    t.wait(lambda: t.js("() => !document.getElementById('alignBtn').disabled"), 30)
    t.js("() => document.getElementById('alignBtn').click()")
    t.wait(lambda: t.js("() => !document.getElementById('alModeOverlay').classList.contains('hidden') || !document.getElementById('dialogOverlay').classList.contains('hidden')"), 8)
    t.js("() => { const o = document.getElementById('dialogOverlay'); if (o.classList.contains('hidden')) return; const b = [...o.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Align cameras'); if (b) b.click(); }")
    time.sleep(0.3)
    # (2026-12-18: abre a janela de escolha; os testes seguem pelo Automatic, a não ser que escolham o Manual)
    t.wait(lambda: t.js("() => !document.getElementById('alModeOverlay').classList.contains('hidden')"), 8)
    t.js("() => { const c = document.querySelector('.al-mode-card[data-mode=auto]'); if (c && !c.classList.contains('on')) c.click(); }")
    time.sleep(0.2)


class T:
    """Tudo de uma rodada: pastas, o app, o Lightroom de mentira e a página."""

    def __init__(self, pw):
        self.tmp = tempfile.mkdtemp(prefix="stillpoint-host-")
        self.home = os.path.join(self.tmp, "home")
        self.data = os.path.join(self.tmp, "data")
        self.project = os.path.join(self.tmp, "Projects", PROJECT)
        os.makedirs(self.home)
        os.makedirs(self.data)
        for sub in ("Originals", "Edited", "Exports"):
            os.makedirs(os.path.join(self.project, sub))
        with open(os.path.join(self.project, "stillpoint-project.json"), "w") as f:
            json.dump({"stillpoint": "project", "version": 1, "name": PROJECT, "created": "2026-11-06T00:00:00", "sessions": []}, f)
        self.catalog = os.path.join(self.project, "Lightroom", PROJECT, PROJECT + ".lrcat")
        os.makedirs(os.path.dirname(self.catalog))
        open(self.catalog, "w").close()
        lr_app = os.path.join(self.tmp, "Adobe Lightroom Classic.app")
        os.makedirs(lr_app)
        self.ps_app = os.path.join(self.tmp, "Adobe Photoshop 2026.app")   # (o Photoshop de mentira: só precisa existir)
        os.makedirs(self.ps_app)
        with open(os.path.join(self.data, "settings.txt"), "w") as f:
            f.write("project=%s\nlightroomPath=%s\nphotoshopPath=%s\npref.splash=off\n" % (self.project, lr_app, self.ps_app))
        env = dict(os.environ, HOME=self.home, STILLPOINT_DATA=self.data, STILLPOINT_RESOURCES=ROOT,
                   STILLPOINT_FAKE_CAMERAS="4", STILLPOINT_TEST_PORT=str(PORT), STILLPOINT_TEST_LR_RUNNING="1",
                   STILLPOINT_NO_RATIO_ASK="1",  # (os cenários antigos são do tempo em que as sessões nasciam "As shot"; rig_ratio liga a pergunta)
                   STILLPOINT_TEST_CAMERAS=os.path.join(self.tmp, "cameras-changed.txt"))
        self.app_log = open(os.path.join(self.tmp, "app-stderr.txt"), "w")
        self.env = env
        self.app = subprocess.Popen([os.path.join(BUILD, "StillpointHost")], env=env, stdout=self.app_log, stderr=self.app_log)
        self.lr = FakeLightroom(os.path.join(self.data, "lightroom"), self.catalog)
        self.browser = pw.chromium.launch()
        self.page = self.browser.new_page(viewport={"width": 1440, "height": 900})
        # (a prévia do Framing abre tocando; nos testes abre parada, para a foto na tela não mudar no meio de uma conferência)
        self.page.add_init_script("window.stillpointQuietPreview = true; window.stillpointNoRigOffer = true;")
        self.errors = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        for _ in range(100):
            try:
                self.page.goto("http://127.0.0.1:%d/" % PORT)
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.1)
        self.page.wait_for_selector("#shootBtn", timeout=15000)
        time.sleep(1.5)

    def restart_app(self):
        """Fecha o Stillpoint e abre de novo, com os mesmos dados (o que ficou gravado é o que volta)."""
        self.app.kill()
        self.app.wait()
        time.sleep(0.5)
        self.app = subprocess.Popen([os.path.join(BUILD, "StillpointHost")], env=self.env, stdout=self.app_log, stderr=self.app_log)
        for _ in range(100):
            try:
                self.page.goto("http://127.0.0.1:%d/" % PORT)
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.1)
        self.page.wait_for_selector("#shootBtn", timeout=15000)
        time.sleep(1.5)

    def close(self):
        try:
            self.browser.close()
        finally:
            self.lr.stop()
            self.app.kill()
            self.app.wait()

    # ---------------- o que o app tem ----------------

    def js(self, expr, *args):
        return self.page.evaluate(expr, *args)

    def sessions(self):
        return self.js("() => window.listSessions()") or []

    def session(self, name):
        return next((s for s in self.sessions() if s["name"] == name), None)

    def editing(self):
        return (self.js("() => window.adobeEditing()") or {}).get("sessions", {})

    def trash(self):
        return (self.js("() => window.trashList()") or {}).get("items", [])

    def edit_tag(self, name):
        """A etiqueta In Lightroom da sessão na lista (o que a pessoa vê)."""
        return self.js("(n) => !!document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"] .edit-tag')", name)

    def project_tag(self, name):
        return self.js("(n) => { const t = document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"] .project-tag'); return t ? t.textContent : null; }", name)

    def badges(self):
        """Fotos com o selo LR na fileira de miniaturas (sessão aberta)."""
        return self.js("() => [...document.querySelectorAll('#sessionGallery .carousel > li')].map((li, i) => !!li.querySelector('.frame-app'))")

    def wait(self, cond, timeout=12, step=0.3):
        end = time.time() + timeout
        last = None
        while time.time() < end:
            try:
                last = cond()
                if last:
                    return last
            except Exception as e:  # noqa: BLE001
                last = e
            time.sleep(step)
        return last if not last else False

    # ---------------- o que a pessoa faz no Stillpoint ----------------

    def dialog_title(self):
        return self.js("() => !document.getElementById('dialogOverlay').classList.contains('hidden') && document.getElementById('dialogTitle').textContent")

    def dialog_click(self, starts):
        return self.js("(t) => { const b = [...document.querySelectorAll('#dialogActions button')].find(x => x.textContent.trim().startsWith(t)); if (!b) return false; b.click(); return true; }", starts)

    def shoot(self, keep_as_shot=True):
        """Fotografa com as câmeras simuladas. O aviso Mixed ratios (só no primeiro disparo de cada combinação de
        câmeras) é respondido com Keep as shot (padrão) ou com o recorte sugerido."""
        before = {s["name"] for s in self.sessions()}
        self.js("() => { const d = document.getElementById('downloadWait'); if (d) { d.value = '1'; d.dispatchEvent(new Event('input')); d.dispatchEvent(new Event('change')); } }")
        self.wait(lambda: self.js("() => !document.getElementById('shootBtn').disabled"), 20)
        self.page.click("#shootBtn")
        new = self.wait(lambda: [s["name"] for s in self.sessions() if s["name"] not in before and len(s["photos"]) >= 4], 40)
        # (2026-12-23: a janela "Mixed ratios" acabou junto com o "As shot"; a sessão ganha sozinha a proporção da
        # maioria das fotos. Espera a página mostrar a sessão e gravar a proporção dela.)
        self.mixed_asked = False
        if new:
            self.wait(lambda: self.js("(n) => !!document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"]')", new[0]), 10)
            self.wait(lambda: (self.session(new[0]) or {}).get("crop"), 8)
            time.sleep(0.6)
        if self.mixed_asked:
            if keep_as_shot:
                self.dialog_click("Keep as shot")
            else:
                self.js("() => { const b = document.querySelector('#dialogActions button.btn-primary'); b && b.click(); }")
            time.sleep(0.4)
        self.dismiss()
        return new[0] if new else None

    def dismiss(self):
        """Fecha avisos que aparecem sozinhos (Mixed ratios etc.)."""
        for _ in range(3):
            if self.js("() => !document.getElementById('dialogOverlay').classList.contains('hidden')"):
                self.js("() => { const b = document.querySelector('#dialogActions button.btn-primary') || document.querySelector('#dialogActions button'); b && b.click(); }")
                time.sleep(0.3)

    def open_session(self, name):
        self.dismiss()
        # Na data: no meio da linha pode estar a etiqueta In Lightroom, que abre o Export › Edit
        self.page.click('#sessionList li.folder[data-name="%s"] .folder-date' % name)
        time.sleep(0.8)

    def session_menu(self, name, item):
        self.dismiss()
        self.page.click('#sessionList li.folder[data-name="%s"] .folder-date' % name, button="right")
        time.sleep(0.3)
        self.menu(item)

    def photo_menu(self, index, item):
        self.page.click("#sessionGallery .carousel > li:nth-child(%d)" % (index + 1), button="right")
        time.sleep(0.3)
        self.menu(item)

    def menu(self, item):
        ok = self.js("(t) => { const b = [...document.querySelectorAll('.app-menu button')].find(x => x.textContent.trim().startsWith(t)); if (!b) return false; b.click(); return true; }", item)
        if not ok:
            raise RuntimeError("menu item not found: " + item)
        time.sleep(0.4)

    def button(self, text):
        ok = self.js("(t) => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === t && x.offsetParent); if (!b) return false; b.click(); return true; }", text)
        if not ok:
            raise RuntimeError("button not found: " + text)
        time.sleep(0.4)
        if text == "Cancel":
            self.leave_align()

    def leave_align(self):
        """Cancel no Align cameras com trabalho feito pergunta antes de sair: confirma."""
        if self.js("() => { const b = [...document.querySelectorAll('#dialogOverlay button')].find((x) => x.textContent.trim() === 'Leave without saving' && x.offsetParent); if (!b) return false; b.click(); return true; }"):
            time.sleep(0.4)

    def undo(self):
        self.page.keyboard.press("Control+z")
        time.sleep(0.15)

    def redo(self):
        self.page.keyboard.press("Control+Shift+z")
        time.sleep(0.15)

    # ---- Export › 2 Edit (a edição no Lightroom fica no Export desde 2026-11-07; a janela principal só mostra) ----
    def export_open(self):
        return self.js("() => !document.getElementById('exportOverlay').classList.contains('hidden')")

    def export_step(self):
        return self.js("() => { const b = document.querySelector('#exportSteps .export-step.on'); return b ? b.textContent.trim() : null; }")

    def export_edit(self, name):
        """Abre o Export (Export sessions, na barra de cima) e vai ao passo 2 · Edit da sessão."""
        self.dismiss()
        if not self.export_open():
            self.page.click("#saveBtn")
            self.wait(lambda: self.export_open(), 5)
            time.sleep(0.6)
        if self.export_step() == "1 Sessions":
            self.js("() => document.getElementById('exportConfirm').click()")
            self.wait(lambda: self.export_step() == "2 Edit", 5)
        self.page.click('#exportList li.export-item[data-name="%s"]' % name)
        time.sleep(0.5)

    def close_export(self):
        for _ in range(3):
            if not self.export_open():
                return True
            self.dismiss_other()
            self.js("() => document.getElementById('exportCancel').click()")
            if self.wait(lambda: self.dialog_title() == "Leave Export sessions?", 3):
                self.dialog_click("Leave")
            if self.wait(lambda: not self.export_open(), 3):
                time.sleep(0.3)
                return True
        line("      (could not close Export: dialog %r)" % self.dialog_title())
        return False

    def dismiss_other(self):
        t = self.dialog_title()
        if t and t != "Leave Export sessions?":
            line("      (closing a dialog: %r)" % t)
            self.dismiss()

    def lr_block_button(self, starts):
        return self.js("(t) => { const b = [...document.querySelectorAll('#exportSettings .lr-block button')].find(x => x.textContent.trim().startsWith(t)); if (!b) return false; b.click(); return true; }", starts)

    def strip_menu(self, index, item):
        """Botão direito numa miniatura da fileira do Export › Edit."""
        self.page.click("#exportSettings .export-strip > li:nth-child(%d)" % (index + 1), button="right")
        time.sleep(0.3)
        self.menu(item)

    def edit_in_lightroom(self, name, crop_answer="Send as shot", keep_open=False):
        self.export_edit(name)
        self.lr_block_button("Edit")
        if self.wait(lambda: self.dialog_title() == "Crop before Lightroom Classic?", 2):
            self.dialog_click(crop_answer)
        ok = self.wait(lambda: self.edit_tag(name), 15)
        if not keep_open:
            self.close_export()
        return ok

    def delete_edit(self, name, index):
        """Revert to original… de uma foto: botão direito na miniatura do Export › Edit, confirma e fecha o Export."""
        self.export_edit(name)
        self.strip_menu(index, "Revert to original")
        self.button("Revert to original")
        self.close_export()

    def open_trash(self):
        self.page.click("#trashBtn")
        self.page.wait_for_selector("#trashOverlay:not(.hidden)", timeout=5000)
        time.sleep(0.6)

    def close_trash(self):
        self.js("() => { const o = document.getElementById('trashOverlay'); const b = o && [...o.querySelectorAll('button')].find(x => x.textContent.trim() === 'Close'); b && b.click(); }")
        time.sleep(0.4)

    def restore_in_trash(self, match=None, item_id=None):
        """Restore na linha da lixeira: a do item item_id, ou a primeira cujo texto tem match."""
        ok = self.js("([m, id]) => { const li = [...document.querySelectorAll('#trashOverlay li.trash-row')].find(x => id ? x.dataset.id === id : x.textContent.includes(m)); if (!li) return false; const b = [...li.querySelectorAll('button')].find(x => x.textContent.trim() === 'Restore'); if (!b) return false; b.click(); return true; }", [match, item_id])
        time.sleep(0.6)
        self.dismiss_restore_all()
        return ok

    def dismiss_restore_all(self):
        if self.js("() => !document.getElementById('dialogOverlay').classList.contains('hidden')"):
            self.js("() => { const b = [...document.querySelectorAll('#dialogActions button')].find(x => x.textContent.trim() === 'Restore all') || document.querySelector('#dialogActions button.btn-primary'); b && b.click(); }")
            time.sleep(0.6)

    # ---------------- o que o Lightroom tem ----------------

    def originals(self, name):
        return os.path.join(self.project, "Originals", name)

    def lr_collection(self, name):
        title = self.lr_title(name)
        for (project, t), photos in self.lr.collections.items():
            if t == title:
                return [os.path.basename(p) for p in photos]
        return None

    def lr_title(self, name):
        return self.js("(n) => { const s = (window.__lastSessions || []).find(x => x.name === n); return null; }", name) or self._title(name)

    def _title(self, name):
        # O título que o Stillpoint deu à coleção (está no pedido que o Lightroom recebeu)
        for (project, t) in list(self.lr.collections.keys()) + [k for k, _ in self.lr.removed]:
            return t
        return None

    def shot(self, label):
        path = os.path.join(BUILD, "fail-%s.png" % "".join(c if c.isalnum() else "-" for c in label)[:60])
        try:
            self.page.screenshot(path=path)
        except Exception:  # noqa: BLE001
            pass
        return path


def check(t, name, ok, detail=None):
    global passed, failed
    if ok:
        passed += 1
        line("PASS  " + name)
    else:
        failed += 1
        line("FAIL  " + name + ("   [%s]" % (detail,) if detail is not None else ""))
        line("      screenshot: " + t.shot(name))
    return ok


def photo_state(t, name):
    """Por foto: tem editada no Stillpoint? tem edição no Lightroom?"""
    s = t.session(name)
    out = []
    for p in sorted(s["photos"], key=lambda x: x["order"]):
        path = os.path.join(t.originals(name), p["file"])
        out.append((p["file"], bool(p["edited"]), t.lr.edit.get(path) is not None))
    return out


# =================== cenários ===================

def scenario_open_and_export(t):
    line("\n== 1. Edit in Lightroom Classic, then Export to Stillpoint from Lightroom")
    name = t.shoot()
    check(t, "a session was shot with the 4 simulated cameras", name is not None)
    if not name:
        return None
    # Tamanho de todas as fotos da sessão num pedido só, guardado em disco (desempenho, 2026-12-08)
    sz = t.js("(n) => window.sessionSizes(n)", name)
    o0 = t.originals(name)
    jp = [f for f in os.listdir(o0) if f.lower().endswith((".jpg", ".jpeg", ".cr2", ".cr3"))]
    cache = os.path.join(o0, ".previews", "sizes.txt")
    check(t, "sessionSizes: one request gives the size of every photo of the session, and it is kept on disk",
          isinstance(sz, dict) and sorted(sz) == sorted(jp) and all(v[0] > 0 and v[1] > 0 for v in sz.values()) and os.path.exists(cache), (sz, jp))
    sz2 = t.js("(n) => window.sessionSizes(n)", name)
    check(t, "sessionSizes: asked again (now from the disk), the same sizes", sz2 == sz, sz2)
    t.open_session(name)
    check(t, "Edit in Lightroom Classic: the session shows In Lightroom", t.edit_in_lightroom(name))
    col = t.wait(lambda: t.lr_collection(name))
    check(t, "Lightroom has the collection with the 4 photos", col and len(col) == 4, col)
    check(t, "the 4 thumbnails show the LR badge", t.wait(lambda: all(t.badges()) and len(t.badges()) == 4), t.badges())
    # Edita 01 e 02 no Lightroom e exporta a sessão inteira
    o = t.originals(name)
    files = sorted(os.listdir(o))
    photos = [os.path.join(o, f) for f in files if not f.startswith(".") and f != "session.json"]
    t.lr.set_edit(photos[0], (200, 40, 40))
    t.lr.set_edit(photos[1], (40, 200, 40))
    t.lr.export(o, t.project, name)
    check(t, "after the export: Edited 2 / 4", t.wait(lambda: t.project_tag(name) == "Edited 2 / 4"), t.project_tag(name))
    check(t, "the whole session was looked at: it leaves Lightroom (no In Lightroom)", t.wait(lambda: not t.edit_tag(name)))
    check(t, "and the collection leaves Lightroom", t.wait(lambda: t.lr_collection(name) is None), t.lr_collection(name))
    return name, photos


def scenario_cleared(t, name, photos):
    line("\n== 2. An edit taken off in Lightroom and exported leaves Stillpoint")
    check(t, "Edit in Lightroom Classic again", t.edit_in_lightroom(name))
    t.lr.set_edit(photos[1], None)
    t.lr.export(t.originals(name), t.project, name)
    check(t, "Edited 1 / 4", t.wait(lambda: t.project_tag(name) == "Edited 1 / 4"), t.project_tag(name))
    check(t, "the edit of photo 02 is in the trash", t.wait(lambda: any(i.get("editsOnly") and i["session"] == name for i in t.trash())))


def scenario_rig_ratio(t, name, photos):
    """A proporção do rig (decisões do dono, 2026-12-21 e 23): a pergunta antes do primeiro disparo, as sessões nascendo
    com ela e a coluna Rig ratio do Camera settings (V3)."""
    line("\n== Rig ratio: the question before the first shot, sessions born with it, Camera settings")
    t.js("() => window.rigRatio('none')")
    t.env.pop("STILLPOINT_NO_RATIO_ASK", None)
    t.env.update(STILLPOINT_FAKE_CAMERAS="8", STILLPOINT_FAKE_PHOTOS="pole")
    t.restart_app(); time.sleep(2)
    t.wait(lambda: t.js("() => !document.getElementById('shootBtn').disabled"), 30)
    before = {s["name"] for s in t.sessions()}
    t.page.click("#shootBtn"); time.sleep(0.8)
    cards = t.js("() => [...document.querySelectorAll('.ratio-ask-card')].map(c => [c.dataset.ratio, c.classList.contains('on'), c.getBoundingClientRect().top])")
    check(t, "rig ratio: with no ratio chosen, Fire asks 'Choose the aspect ratio of this rig' first, with the four ratios in one row and one marked",
          t.dialog_title() == "Choose the aspect ratio of this rig" and [c[0] for c in cards] == ["3:2", "4:3", "16:9", "1:1"] and len({c[2] for c in cards}) == 1 and sum(1 for c in cards if c[1]) == 1
          and not [s for s in t.sessions() if s["name"] not in before], (t.dialog_title(), cards))
    t.js("() => document.querySelector('.ratio-ask-card[data-ratio=\"16:9\"]').click()"); time.sleep(0.3)
    use = t.js("() => document.querySelector('#dialogActions .btn-primary').textContent")
    t.js("() => document.querySelector('#dialogActions .btn-primary').click()")
    new = t.wait(lambda: [s for s in t.sessions() if s["name"] not in before and len(s["photos"]) >= 8], 40)
    time.sleep(2.5)
    born = t.session(new[0]["name"]) if new else {}
    check(t, "rig ratio: the chosen card names the button (Use 16:9); the shot goes on and the session is born with that ratio, with no Mixed ratios question",
          use == "Use 16:9" and bool(new) and str(born.get("crop", "")).startswith("16:9|") and t.js("() => window.rigRatio()").get("ratio") == "16:9" and t.dialog_title() != "Mixed ratios",
          (use, born.get("crop"), t.dialog_title()))
    t.dismiss()
    t.page.click("#shootBtn")
    again = t.wait(lambda: [s for s in t.sessions() if s["name"] not in before and s["name"] != new[0]["name"] and len(s["photos"]) >= 8], 40)
    check(t, "rig ratio: the next shot does not ask again", bool(again) and t.dialog_title() != "Choose the aspect ratio of this rig", t.dialog_title())
    time.sleep(2); t.dismiss()
    # Camera settings, V3
    t.js("() => document.getElementById('camSettingsBtn').click()"); time.sleep(7)
    cs = t.js("() => { const tb = document.querySelector('#csBody table.cs'); const col = [...tb.rows[0].cells].findIndex(c => c.textContent === 'Rig ratio'); const rows = [...tb.rows].slice(1); return [col, rows[0].cells[col].querySelector('select').value, rows.slice(1).map(r => r.cells[col].innerText.replace(/\\s+/g, ' ').trim())]; }")
    check(t, "Camera settings: the Rig ratio column has the rig's ratio in All cameras, and each camera shows what it records and how much of each photo is used (the ones that differ in amber)",
          cs[0] > 0 and cs[1] == "16:9" and [x.replace(" ", "") for x in cs[2]].count("3:2?") == 7 and cs[2].count("16:9") == 1 and "keeps" not in " ".join(cs[2]) and "100%" not in " ".join(cs[2]), cs)
    t.js("() => document.querySelector('#csBody .cs-rec-diff').click()"); time.sleep(0.5)
    menu = t.js("() => { const ms = [...document.querySelectorAll('body > .app-menu:not(#appMenu)')]; const root = ms.find(m => [...m.querySelectorAll('button')].some(b => b.textContent.startsWith('Set 16:9'))); const q = document.querySelector('#csBody .cs-rec-diff').closest('td').querySelector('.cs-rec-q'); return root ? [root.querySelector('.cs-rec-why') ? 'text' : '', [...root.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? ' [off]' : '')), q.dataset.itip] : null; }")
    check(t, "Camera settings: clicking a camera that differs offers to set the rig's ratio on this camera or on all that differ, with no text in the menu (the explanation is in the ?, including that the app cannot change this camera)",
          bool(menu) and menu[0] == "" and menu[2] == "Not the ratio of the rig. Camera reports: — · Photo: not checked · Kept in 16:9: 84%. The app cannot change the ratio of this camera: change it in the camera menu." and len(menu[1]) == 2 and menu[1][0].startswith("Set 16:9 on this camera") and menu[1][1].startswith("Set 16:9 on the 7 cameras that differ"), menu)
    t.page.keyboard.press("Escape"); time.sleep(0.3)
    if t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')"):
        t.js("() => document.getElementById('camSettingsBtn').click()"); time.sleep(5)
    t.js("() => document.querySelectorAll('body > .app-menu:not(#appMenu)').forEach(m => m.remove())")
    # O botão pequeno ao lado da proporção: uma foto da câmera agora, para conferir (dono, 2026-12-23)
    cell = lambda diff: "(() => { const tds = [...document.querySelectorAll('#csBody td.cs-rigratio')].filter(td => td.querySelector('.cs-rec-shot')); return tds.find(td => !!td.querySelector('.cs-rec-diff') === %s); })()" % ("true" if diff else "false")
    nb = t.js("() => document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-shot').length")
    t.js("() => { %s.querySelector('.cs-rec-shot').click(); }" % cell(True))
    t.wait(lambda: t.js("() => [...document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-q')].some(q => /Photo: 3:2/.test(q.dataset.itip))"), 25)
    r1 = t.js("() => { const q = [...document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-q')].find(q => /Photo: 3:2/.test(q.dataset.itip)); const td = q && q.closest('td'); return td ? [td.querySelector('.cs-rec-diff').textContent, q.dataset.itip, document.querySelectorAll('#csBody td.cs-rec-cannot, #csBody td.cs-rec-conflict').length] : null; }")
    # (dono, 2026-12-29: a foto só confere; não muda a câmera nem diz que não conseguiu mudar)
    # (Q2, 2026-12-29) ícone apagado antes da foto e aceso depois; a caixa de explicação tem veredito e linhas
    r1x = t.js("() => { const q = [...document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-q')].find(q => /Photo: 3:2/.test(q.dataset.itip)); const mine = q.closest('td').querySelector('.cs-rec-shot'); const other = [...document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-shot')].find(b => b !== mine && b.closest('td').querySelector('.cs-rec-diff')); const n = q.itipBuild(); return [other.classList.contains('unchecked'), mine.classList.contains('unchecked'), n.querySelector('.rt-head').textContent + '|' + n.querySelector('.rt-head').className.replace('rt-head ', '') + '|' + [...n.querySelectorAll('.rt-rows > *')].map(e => e.textContent).join(',')]; }")
    check(t, "Camera settings: the small button next to a camera's ratio takes a photo of it and only shows what it records: the row stays amber, the ? says the ratio, how much is kept and 'Photo: 3:2', and the camera is not changed",
          nb == 8 and bool(r1) and r1[0] == "3:2" and r1[1] == "Not the ratio of the rig. Camera reports: — · Photo: 3:2 · Kept in 16:9: 84%. The app cannot change the ratio of this camera: change it in the camera menu." and r1x == [True, False, "Not the ratio of the rig|amber|Camera reports,—,Photo,3:2,Kept in 16:9,84%"] and r1[2] == 0, (nb, r1))
    t.wait(lambda: t.js("() => !document.querySelector('#csBody .cs-rec-shot:disabled')"), 15)
    t.js("() => %s.querySelector('.cs-rec-shot').click()" % cell(False))
    t.wait(lambda: t.js("() => !!document.querySelector('#csBody td.cs-rigratio .cs-rec-q.calm')"), 25)
    r2 = t.js("() => { const q = document.querySelector('#csBody td.cs-rigratio .cs-rec-q.calm'); return q ? [q.closest('td').querySelector('.cs-rec').textContent, q.dataset.itip] : null; }")
    check(t, "... on the camera that already records the rig's ratio, the photo confirms it", bool(r2) and r2[0] == "16:9" and r2[1] == "Checked with a photo. Camera reports: — · Photo: 16:9.", r2)
    t.shot("cs-ratio-check")
    bx = t.js("() => [...document.querySelectorAll('#csBody td.cs-rigratio')].map(td => { const e = td.querySelector('.cs-rec-box, .cs-sel, .app-select') ; const x = td.querySelector('.cs-rec, .cs-rec-diff, .cs-sel, .app-select'); const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), getComputedStyle(x).fontSize, getComputedStyle(x).fontWeight].join('/'); })")
    check(t, "Camera settings: in the Rig ratio column every box has the same size and the same font, All cameras included", len(bx) == 9 and len(set(bx)) == 1, bx)
    # Escolher em All cameras também manda a proporção para as câmeras (dono, 2026-12-24); as simuladas daqui não aceitam
    pick_all = lambda v: t.js("(v) => { const s = document.querySelector('#csBody td.cs-rigratio select.cs-sel'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }", v)
    pick_all("4:3"); time.sleep(1.2)
    ts = t.js("() => [...document.querySelectorAll('.toast')].map(x => x.textContent).join(' | ')")
    check(t, "Camera settings: choosing a ratio in All cameras tries to set it on the cameras, and says how many could not be changed by the app", "4:3: 8 cameras could not be changed by the app" in ts, ts)
    pick_all("16:9"); time.sleep(1.2)
    # Settings › Shooting › Rig ratio › Crop only (dono, 2026-12-24): All cameras só recorta; botão ao lado manda para as câmeras
    def seg_mode(label):
        t.js("() => document.querySelector('[data-item=\"settings\"]').click()"); time.sleep(0.6)
        ok = t.js("(l) => { const b = [...document.querySelectorAll('#settingsRigRatioMode button')].find(x => x.textContent.trim() === l); if (b) b.click(); return !!b; }", label)
        time.sleep(0.3)
        t.js("() => document.getElementById('settingsDone').click()"); time.sleep(0.4)
        return ok
    had = seg_mode("Crop only"); time.sleep(0.6)
    new_toasts = lambda: t.js("() => [...document.querySelectorAll('.toast')].map(x => x.textContent).join(' | ')")
    ap = t.js("() => { const b = document.querySelector('#csBody tr.all td.cs-rigratio .cs-rec-apply, #csBody td.cs-rigratio .cs-rec-apply'); return b ? [b.disabled, b.dataset.itip] : null; }")
    t.js("() => document.querySelector('#csBody td.cs-rigratio .cs-rec-box.crop .cs-rec-apply').parentNode.querySelector('.cs-rec-caret').click()"); time.sleep(0.4)
    t.js("() => [...document.querySelectorAll('body > .app-menu:not(#appMenu) button')].find(b => b.textContent.trim().startsWith('1:1')).click()"); time.sleep(1.2)
    quiet = new_toasts()
    lay = t.js("() => [...document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-box')].map(b => [...b.children].map(x => x.classList.contains('cs-rec-caret') ? 'caret' : x.classList.contains('cs-rec-apply') ? 'apply' : x.classList.contains('cs-rec-shot') ? 'shot' : 'ratio').join(' ') + '/' + Math.round(b.getBoundingClientRect().width))")
    check(t, "... every box is ratio, icon, arrow, with the same width: All cameras has the icon that applies to all where the cameras have the photo icon",
          len(lay) == 9 and lay[0].startswith("ratio apply caret/") and all(x.startswith("ratio shot caret/") for x in lay[1:]) and len(set(x.split("/")[1] for x in lay)) == 1, lay)
    t.shot("cs-ratio-crop-only")
    check(t, "Settings › Shooting › Rig ratio › Crop only: All cameras gets a button beside it, and choosing a ratio there does not touch the cameras",
          had and bool(ap) and ap[0] is False and "on every camera" in ap[1] and "1:1: 8 cameras" not in quiet, (had, ap, quiet))
    t.js("() => document.querySelector('#csBody td.cs-rigratio .cs-rec-apply').click()"); time.sleep(1.2)
    loud = new_toasts()
    check(t, "... the button beside All cameras is what sends the ratio to every camera", "1:1: 8 cameras could not be changed by the app" in loud, loud)
    t.js("() => document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-box .cs-rec-caret')[1].click()"); time.sleep(0.5)
    geo = lambda: t.js("() => { const m = document.querySelector('body > .app-menu:not(#appMenu)'); if (!m) return null; const r = m.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), m.innerText]; }")
    g1 = geo()
    t.js("() => document.querySelectorAll('body > .app-menu:not(#appMenu)').forEach(m => m.remove())")
    t.js("() => document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-box')[1].querySelector('.cs-rec-diff, .cs-rec-pick').click()"); time.sleep(0.5)
    g2 = geo()
    check(t, "... the list of a camera is the same, in the same place, whether the click is on the ratio or on the arrow", bool(g1) and g1 == g2, (g1, g2))
    bxr = t.js("() => { const r = document.querySelectorAll('#csBody td.cs-rigratio .cs-rec-box')[1].getBoundingClientRect(); return [Math.round(r.left), Math.round(r.bottom), Math.round(r.width)]; }")
    check(t, "... and it is lined up with the box: same left edge, right below it, at least as wide", bool(g2) and g2[0] == bxr[0] and 0 <= g2[1] - bxr[1] <= 5 and g2[2] >= bxr[2], (g2[:3] if g2 else None, bxr))
    mn = t.js("() => { const m = document.querySelector('body > .app-menu:not(#appMenu)'); return m ? m.innerText : ''; }")
    check(t, "... and clicking the ratio of a camera opens its own list of ratios (here: the app cannot change this camera)", "cannot change the ratio of this camera" in mn, mn)
    t.js("() => document.querySelectorAll('body > .app-menu:not(#appMenu)').forEach(m => m.remove())")
    seg_mode("Sets the cameras"); time.sleep(0.6)
    check(t, "... back to Sets the cameras, the button is gone", t.js("() => !document.querySelector('#csBody td.cs-rigratio .cs-rec-apply')"))
    pick_all("16:9"); time.sleep(1.2)
    # Um pedido só para várias câmeras (lista com vírgulas): o caminho que a proporção usa quando nem todas aceitam
    iso = lambda: t.js("() => [...document.querySelectorAll('#csBody table.cs tr')].slice(2, 6).map(tr => { const s = tr.querySelector('select.cs-sel'); return s ? s.value : ''; })")
    i0 = iso()
    other = t.js("(cur) => { const s = document.querySelectorAll('#csBody table.cs tr')[2].querySelector('select.cs-sel'); return [...s.options].map(o => o.value).find(v => v !== cur); }", i0[0])
    names = t.js("() => [...document.querySelectorAll('#csBody table.cs tr')].slice(2, 4).map(tr => tr.cells[0].innerText.split(/\\s+/)[1])")
    t.js("(a) => window.setCameraSetting(a[0], 'iso', a[1])", [",".join(names), other])
    t.wait(lambda: iso()[:2] == [other, other], 10)
    i1 = iso()
    check(t, "Camera settings: one request can set the same value on a list of cameras, and only on them", i1[:2] == [other, other] and i1[2:] == i0[2:], (names, i0, i1))
    t.js("(a) => window.setCameraSetting(a[0], 'iso', a[1])", [",".join(names), i0[0]]); time.sleep(1.5)
    t.js("() => document.getElementById('csDone').click()"); time.sleep(0.6)
    t.undo(); time.sleep(0.2)
    t.js("() => window.rigRatio('none')")
    t.env["STILLPOINT_NO_RATIO_ASK"] = "1"
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env.pop("STILLPOINT_FAKE_PHOTOS", None)
    t.restart_app()


def scenario_nested_restore_undo(t, name, photos):
    """O ÚLTIMO cenário (apaga o projeto aberto): Restore de uma foto de dentro de uma sessão de dentro de um projeto
    apagado, com outro projeto aberto, e o desfazer (caso do dono, 2026-12-20: o ⌘Z respondia "Session not found")."""
    line("\n== Restore of a photo inside a session inside a deleted project, with another project open, and its undo")
    sess = t.shoot()
    me = t.session(sess)
    t.js("(a) => window.deletePhotos(a[0], a[1])", [sess, me["photos"][1]["file"]]); time.sleep(1.5)
    t.js("(n) => window.deleteSession(n)", sess); time.sleep(1.2)
    d = t.js("() => window.projectDelete()"); time.sleep(1.2)
    t.js("() => window.projectNew('Nested Other')").get("project"); time.sleep(1.2)
    t.js("() => location.reload()"); time.sleep(3)
    snap = lambda: sorted([(i["id"], i["deletedAt"], bool(i.get("restored"))) for i in t.trash() if d.get("id", "?")[4:] in i["id"]])
    a = snap()
    t.open_trash()
    clicked = t.js("(n) => { const li = [...document.querySelectorAll('#trashList li.trash-row')].find(l => l.dataset.id.includes(n) && /^Photo /.test(l.querySelector('.trash-main b').textContent)); if (!li) return false; [...li.querySelectorAll('button')].find(b => b.textContent === 'Restore').click(); return true; }", d.get("id", "?")[4:])
    gone = t.wait(lambda: snap() == [], 10)
    t.close_trash()
    t.undo()
    back = t.wait(lambda: snap() == a, 10)
    check(t, "nested Restore with another project open: the photo brings its session and its project back; ⌘Z sends the three back to the Trash exactly as they were (same items, same dates)",
          len(a) == 3 and clicked and gone and back, (a, clicked, gone, snap()))
    t.redo()
    again = t.wait(lambda: snap() == [], 10)
    t.undo()
    check(t, "... ⌘⇧Z restores the three again, and ⌘Z undoes it again", again and t.wait(lambda: snap() == a, 10), snap())


def scenario_delete_edit_undo(t, name, photos):
    line("\n== 3. Delete edit, ⌘Z and ⌘⇧Z (also quickly)")
    t.open_session(name)
    t.delete_edit(name, 0)
    check(t, "Delete edit: Edited tag gone (no edited photo)", t.wait(lambda: t.session(name)["edited"] == 0), t.session(name)["edited"])
    check(t, "Delete edit: photo 01 back to the original in Lightroom", t.wait(lambda: t.lr.edit.get(photos[0]) is None))
    t.undo()
    check(t, "⌘Z: the edit is back in Stillpoint", t.wait(lambda: t.session(name)["edited"] == 1))
    check(t, "⌘Z: the edit is back in Lightroom", t.wait(lambda: t.lr.edit.get(photos[0]) is not None))
    check(t, "⌘Z: the session does not go back to Lightroom (no In Lightroom)", not t.wait(lambda: t.edit_tag(name), 4))
    check(t, "⌘Z: no collection in Lightroom", t.lr_collection(name) is None, t.lr_collection(name))
    for _ in range(4):
        t.redo()
        t.undo()
    t.redo()
    time.sleep(6)
    st = photo_state(t, name)
    check(t, "⌘⇧Z/⌘Z quickly, ending on ⌘⇧Z: no edit in Stillpoint", not st[0][1], st)
    check(t, "... and no edit in Lightroom (both the same)", st[0][1] == st[0][2], st)
    t.undo()
    time.sleep(6)
    st = photo_state(t, name)
    check(t, "one more ⌘Z: the edit in both", st[0][1] and st[0][2], st)
    check(t, "no In Lightroom after all that", not t.edit_tag(name))
    check(t, "no collection in Lightroom after all that", t.lr_collection(name) is None, t.lr_collection(name))
    # Restore de uma editada pela lixeira entra no desfazer (decisão do dono, 2026-12-20)
    n0 = t.session(name)["edited"]
    old = [(i["id"], i["deletedAt"]) for i in t.trash() if i["session"] == name and i.get("editsOnly") and not i.get("restored")]
    t.delete_edit(name, 0)
    t.wait(lambda: t.session(name)["edited"] == n0 - 1)
    eds = lambda: [x for x in [(i["id"], i["deletedAt"]) for i in t.trash() if i["session"] == name and i.get("editsOnly") and not i.get("restored")] if x not in old]
    was = eds()
    t.open_trash()
    t.restore_in_trash(item_id=was[0][0]) if was else None
    t.close_trash()
    back = t.wait(lambda: t.session(name)["edited"] == n0 and not eds())
    t.undo()
    again = t.wait(lambda: t.session(name)["edited"] == n0 - 1 and eds() == was)
    t.redo()
    check(t, "an edit restored from the Trash: ⌘Z sends it back to the Trash as it was there (same item, same date); ⌘⇧Z restores it again",
          len(was) == 1 and back and again and t.wait(lambda: t.session(name)["edited"] == n0 and not eds()), (was, eds(), n0, back, again, t.session(name)["edited"]))
    time.sleep(3)


def scenario_photo_delete_restore(t, name, photos):
    line("\n== 4. Delete photo / restore while in Lightroom")
    check(t, "Edit in Lightroom Classic again", t.edit_in_lightroom(name))
    t.open_session(name)
    t.photo_menu(2, "Delete photo 03")
    t.button("Delete")
    check(t, "photo 03 leaves the Lightroom collection", t.wait(lambda: t.lr_collection(name) is not None and len(t.lr_collection(name)) == 3), t.lr_collection(name))
    t.undo()
    check(t, "⌘Z: photo 03 back in the collection", t.wait(lambda: t.lr_collection(name) is not None and len(t.lr_collection(name)) == 4), t.lr_collection(name))
    t.photo_menu(2, "Delete photo 03")
    t.button("Delete")
    t.wait(lambda: len(t.lr_collection(name) or []) == 3)
    t.open_trash()
    mine = lambda: [(i["id"], i["deletedAt"]) for i in t.trash() if i["session"] == name and not i.get("whole") and not i.get("restored") and not i.get("editsOnly")]
    was = mine()
    t.restore_in_trash("Photo 03")
    t.close_trash()
    check(t, "Restore in the trash: photo 03 back in the collection", t.wait(lambda: len(t.lr_collection(name) or []) == 4), t.lr_collection(name))
    # O Restore entra no desfazer (decisão do dono, 2026-12-20): a foto volta para a lixeira como estava lá
    t.undo()
    check(t, "⌘Z after a Restore: photo 03 goes back to the Trash as it was there (same item, same date) and leaves the collection again",
          t.wait(lambda: mine() == was and len(t.lr_collection(name) or []) == 3) and len(was) == 1, (was, mine(), t.lr_collection(name)))
    t.redo()
    check(t, "⌘⇧Z: the Restore is done again (photo 03 back in the session and in the collection)", t.wait(lambda: not mine() and len(t.lr_collection(name) or []) == 4), (mine(), t.lr_collection(name)))
    check(t, "the 4 thumbnails show the LR badge", t.wait(lambda: len(t.badges()) == 4 and all(t.badges())), t.badges())


def scenario_remove_from_collection(t, name, photos):
    line("\n== 5. Remove from Collection inside Lightroom")
    title = t._title(name)
    t.lr.remove_from_collection(PROJECT, title, [os.path.basename(photos[1])])
    check(t, "photo 02 loses the LR badge", t.wait(lambda: t.badges()[1] is False), t.badges())
    t.lr.undo_remove_from_collection(PROJECT, title, [photos[1]])
    check(t, "Edit › Undo in Lightroom: the badge is back", t.wait(lambda: t.badges()[1] is True), t.badges())
    t.lr.remove_from_collection(PROJECT, title, [os.path.basename(p) for p in photos])
    check(t, "all photos removed from the collection: no In Lightroom", t.wait(lambda: not t.edit_tag(name)))
    t.lr.undo_remove_from_collection(PROJECT, title, photos)
    check(t, "Edit › Undo in Lightroom: In Lightroom again", t.wait(lambda: t.edit_tag(name)))


def scenario_delete_session(t, name, photos):
    line("\n== 6. Session deleted in Stillpoint while in Lightroom")
    t.session_menu(name, "Delete session")
    t.dismiss_delete()
    check(t, "the session is in the trash", t.wait(lambda: t.session(name) is None))
    check(t, "its collection leaves Lightroom", t.wait(lambda: t.lr_collection(name) is None), t.lr_collection(name))
    t.open_trash()
    item = next((i for i in t.trash() if i["session"] == name and i.get("whole") and not i.get("restored") and not i.get("isProject")), None)
    check(t, "the trash lists the whole session", item is not None, [(i["session"], i.get("whole")) for i in t.trash()])
    check(t, "its Restore button is clicked", item is not None and t.restore_in_trash(item_id=item["id"]))
    t.close_trash()
    check(t, "Restore in the trash: the session is back", t.wait(lambda: t.session(name) is not None))
    whole = lambda: [(i["id"], i["deletedAt"]) for i in t.trash() if i["session"] == name and i.get("whole") and not i.get("restored") and not i.get("isProject")]
    t.undo()
    check(t, "⌘Z after a Restore: the session goes back to the Trash as it was there (same item, same date)",
          t.wait(lambda: t.session(name) is None and whole() == [(item["id"], item["deletedAt"])]), (item and (item["id"], item["deletedAt"]), whole()))
    t.redo()
    check(t, "⌘⇧Z: the session is restored again", t.wait(lambda: t.session(name) is not None and not whole()), whole())
    check(t, "... without In Lightroom (only an action in Lightroom puts it back there)", not t.wait(lambda: t.edit_tag(name), 5))
    check(t, "... and Lightroom has no collection", t.lr_collection(name) is None, t.lr_collection(name))
    check(t, "Edit in Lightroom Classic again", t.edit_in_lightroom(name))
    t.session_menu(name, "Delete session")
    t.dismiss_delete()
    t.wait(lambda: t.lr_collection(name) is None)
    t.lr.undo_collection_removal()
    check(t, "Edit › Undo in Lightroom: the session comes back from the trash", t.wait(lambda: t.session(name) is not None, 15))
    check(t, "... with In Lightroom", t.wait(lambda: t.edit_tag(name)))


def scenario_cancel(t, name, photos):
    line("\n== 7. Cancel editing in the Lightroom panel")
    if not t.edit_tag(name):
        t.edit_in_lightroom(name)
    other = next((s["name"] for s in t.sessions() if s["name"] != name), None) or t.shoot()
    if other:
        t.open_session(other)
    if not t.edit_tag(name):
        t.edit_in_lightroom(name)
    t.lr.cancel_editing(PROJECT, t._title(name), name, t.project)
    check(t, "Cancel editing: no In Lightroom", t.wait(lambda: not t.edit_tag(name)))
    check(t, "the toast says Editing cancelled", t.wait(lambda: "Editing cancelled" in (t.js("() => document.body.innerText") or "")))
    check(t, "Stillpoint shows the session (comes to the front with it)", t.wait(lambda: t.js("(n) => !!document.querySelector('#sessionList li.folder.active[data-name=\"' + n + '\"]')", name)))


def scenario_rapid_in_lightroom(t, name, photos):
    line("\n== 8. ⌘Z / ⌘⇧Z quickly while the session is in Lightroom")
    if not t.edit_tag(name):
        check(t, "Edit in Lightroom Classic again", t.edit_in_lightroom(name))
    t.open_session(name)
    # Delete edit da 01 e desfazer/refazer rápido: a coleção e o In Lightroom ficam
    if t.session(name)["photos"][0]["edited"]:
        t.delete_edit(name, 0)
        for _ in range(3):
            t.undo()
            t.redo()
        t.undo()
        time.sleep(6)
        st = photo_state(t, name)
        check(t, "Delete edit + quick ⌘Z/⌘⇧Z, ending on ⌘Z: the edit in both programs", st[0][1] and st[0][2], st)
        check(t, "... still In Lightroom", t.edit_tag(name))
        check(t, "... the collection still has the 4 photos", len(t.lr_collection(name) or []) == 4, t.lr_collection(name))
    # Apagar a foto 04 e desfazer/refazer rápido
    t.photo_menu(3, "Delete photo 04")
    t.button("Delete")
    for _ in range(3):
        t.undo()
        t.redo()
    t.undo()
    time.sleep(6)
    here = [p["file"] for p in t.session(name)["photos"]]
    col = t.lr_collection(name) or []
    check(t, "Delete photo + quick ⌘Z/⌘⇧Z, ending on ⌘Z: 4 photos in Stillpoint", len(here) == 4, here)
    check(t, "... and the same 4 in the Lightroom collection", sorted(here) == sorted(col), (here, col))
    check(t, "... every thumbnail with the LR badge", t.wait(lambda: len(t.badges()) == 4 and all(t.badges())), t.badges())
    # Apagar a sessão e desfazer/refazer rápido, terminando com ela de volta
    t.session_menu(name, "Delete session")
    t.dismiss_delete()
    for _ in range(3):
        t.undo()
        t.redo()
    t.undo()
    time.sleep(7)
    check(t, "Delete session + quick ⌘Z/⌘⇧Z, ending on ⌘Z: the session is here", t.session(name) is not None)
    tag, col = t.edit_tag(name), t.lr_collection(name)
    check(t, "... In Lightroom only if Lightroom has the collection (they agree)", bool(tag) == (col is not None), (tag, col))


def scenario_crop_before_lightroom(t, name, photos):
    line("\n== 9. Mixed ratios: the session gets the ratio of most of its photos, and Lightroom gets that crop")
    s1 = t.shoot()
    check(t, "a new session with mixed ratios gets 3:2 by itself (no As shot)", s1 is not None and str((t.session(s1) or {}).get("crop", "")).startswith("3:2"), t.session(s1) and t.session(s1).get("crop"))
    if not s1:
        return
    tag1 = t.js("(n) => { const li = document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"]'), g = li && li.querySelector('.ratio-tag'); return g ? g.textContent.trim() : ''; }", s1)
    check(t, "... and its tag in the list says 3:2", tag1 == "3:2", tag1)
    t.export_edit(s1)
    seg = t.js("() => [...document.querySelectorAll('#exportOverlay .seg button, #exportOverlay .segmented button')].map(x => x.textContent.trim())")
    t.lr_block_button("Edit")
    check(t, "Edit in Lightroom Classic goes straight, with no question", t.wait(lambda: t.edit_tag(s1), 15) and not t.dialog_title(), t.dialog_title())
    t.close_export()
    check(t, "the session keeps the crop for Export (3:2)", str((t.session(s1) or {}).get("crop", "")).startswith("3:2"), (t.session(s1) or {}).get("crop"))
    o = t.originals(s1)
    sizes = {}
    from PIL import Image
    for p in sorted(os.listdir(o)):
        if p.startswith(".") or p == "session.json":
            continue
        with Image.open(os.path.join(o, p)) as im:
            sizes[os.path.join(o, p)] = im.size
    ok, details = True, []
    for path, (w, h) in sizes.items():
        c = t.lr.crops.get(path)
        if c is None:
            ok = False
            details.append(os.path.basename(path) + ": no crop sent")
            continue
        cw, ch = (c[2] - c[0]) * w, (c[3] - c[1]) * h
        if abs(cw / ch - 1.5) > 0.01:
            ok = False
        details.append("%s %dx%d -> %.0fx%.0f" % (os.path.basename(path)[:2], w, h, cw, ch))
    check(t, "Lightroom gets a 3:2 crop for every photo (the 16:9 ones cut at the sides)", ok, "; ".join(details))
    tags = t.js("() => [...document.querySelectorAll('#sessionList .ratio-tag')].map(x => x.textContent.trim())")
    check(t, "no session in the list is tagged As shot", bool(tags) and not any(x.lower() == "as shot" for x in tags), tags)


def scenario_export_edit(t, name, photos):
    t.open_session(name); time.sleep(1.2)
    mp = t.js("() => { const b = document.getElementById('sessionAlignView'); return b ? { shown: !b.classList.contains('hidden'), dis: [...b.children].map((x) => x.disabled), on: [...b.children].filter((x) => x.classList.contains('on')).map((x) => x.textContent), tip: b.children[1].title } : {}; }")
    if True:
        check(t, "main window: a session with no alignment and cameras of different shapes has Aligned lit (the crop to the ratio of the session applies)", mp.get("shown") and mp.get("dis") == [False, False] and mp["on"] == ["Aligned"], mp)
    line("\n== 10. The editing lives in Export › 2 Edit; the main window only shows")
    s = t.shoot()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.dismiss()
    t.page.click('#sessionList li.folder[data-name="%s"] .folder-date' % s, button="right")
    time.sleep(0.3)
    items = t.js("() => [...document.querySelectorAll('.app-menu button')].map(b => b.textContent.trim())")
    t.page.keyboard.press("Escape")
    check(t, "session menu: no Edit in Lightroom Classic / Done editing / Delete edits", items and not any(("Lightroom" in i) or i.startswith("Done editing") or i.startswith("Delete edits") for i in items), items)
    t.open_session(s)
    t.page.click("#sessionGallery .carousel > li:nth-child(1)", button="right")
    time.sleep(0.3)
    items = t.js("() => [...document.querySelectorAll('.app-menu button')].map(b => b.textContent.trim())")
    t.page.keyboard.press("Escape")
    check(t, "photo menu: no Lightroom item", items and not any("Lightroom" in i or i.startswith("Delete edit") for i in items), items)
    check(t, "no Edit in Lightroom Classic button over the large photo", not t.js("() => [...document.querySelectorAll('#sessionGallery button')].some(b => b.textContent.includes('Lightroom'))"))
    # Pelo Export: passos e o bloco do Lightroom
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    steps = t.js("() => [...document.querySelectorAll('#exportSteps .export-step')].map(b => b.dataset.full)")
    check(t, "Export has 4 steps: Sessions, Edit, Outputs, Review", steps == ["1 Sessions", "2 Edit", "3 Outputs", "4 Review"], steps)
    shown = t.js("() => [...document.querySelectorAll('#exportSteps .export-step')].map(b => [b.textContent, b.title.split(' · ')[0]])")
    check(t, "steps at the top (M1, the app standard): the open step shows number and name; the others shrink to the number, with the name on hover",
          len(shown) == 4 and sum(1 for x in shown if x[1] == "") == 1 and all((x[0] == steps[k] and x[1] == "") or (x[0].replace(" ✓", "") == str(k + 1) and x[1] == steps[k][2:]) for k, x in enumerate(shown)), shown)
    # Framing 1:1 no passo 1 (o recorte vai para as miniaturas, a prévia e o Lightroom)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
    time.sleep(0.4)
    t.js("() => [...document.querySelectorAll('#exportSettings .segmented button')].find(b => b.textContent === '1:1').click()")
    time.sleep(0.6)
    t.export_edit(s)
    check(t, "step 1's green button was Edit → and now step 2 · Edit is open", t.export_step() == "2 Edit", t.export_step())
    check(t, "the footer buttons: ← Sessions and Outputs →", t.js("() => document.getElementById('exportBack').textContent === '← Sessions' && document.getElementById('exportConfirm').textContent === 'Outputs →'"))
    check(t, "Lightroom Classic box: Edit in Lightroom Classic, with no Not edited text", t.js("() => { const b = document.querySelector('#exportSettings .app-pair').parentElement; return !!b && !b.textContent.includes('Not edited') && b.textContent.includes('Edit in Lightroom Classic'); }"))
    check(t, "Original / Edited is there, not clickable with no edits", t.js("() => { const v = document.querySelector('#exportSettings .edit-view'); return !!v && [...v.querySelectorAll('button')].every(b => b.disabled); }"))
    cap = lambda: t.js("() => { const c = document.querySelector('#exportSettings .edit-preview .stage-caption b'); return c ? c.textContent : null; }")
    seen = set()
    for _ in range(12):
        seen.add(cap())
        time.sleep(0.12)
    check(t, "the preview plays by itself (play on)", len(seen) >= 3, sorted(x for x in seen if x))
    t.js("() => document.activeElement && document.activeElement.blur()")
    t.page.keyboard.press(" ")
    time.sleep(0.4)
    a = cap(); time.sleep(0.8); b = cap()
    check(t, "space pauses the preview", a == b, (a, b))
    check(t, "outside theater mode: only play/pause and theater buttons (no ‹ › Speed)", t.js("() => { const c = document.querySelector('#exportSettings .edit-ctrls'); return !!c && getComputedStyle(c).display === 'none' && !!document.querySelector('#exportSettings .edit-play') && !!document.querySelector('#exportSettings .edit-preview .lent-theater-btn'); }"))
    t.js("() => document.querySelector('#exportSettings .edit-preview .lent-theater-btn').click()")
    time.sleep(0.5)
    check(t, "theater mode: ‹ ▶ › Speed and Reverse loop appear; the Lightroom box hides", t.js("() => { const o = document.getElementById('exportSettings'); const c = o.querySelector('.edit-ctrls'); return o.classList.contains('theater') && getComputedStyle(c).display === 'flex' && c.querySelectorAll('button:not(.pc-only)').length === 5 && c.textContent.includes('Reverse loop') && getComputedStyle(o.querySelector('.export-rows')).display === 'none'; }"))
    vp = t.page.viewport_size
    ovl = lambda: t.js("() => { const p = document.querySelector('#exportSettings .edit-preview'), v = p.querySelector('.edit-view-theater'), c = p.querySelector('.edit-ctrls'), tb = p.querySelector('.lent-theater-btn'); const a = v.getBoundingClientRect(), b = c.getBoundingClientRect(), x = tb.getBoundingClientRect(); return { shown: getComputedStyle(v).display !== 'none' && a.width > 0, labels: [...v.querySelectorAll('button')].map(q => q.textContent), bg: getComputedStyle(v).backgroundColor, clear: a.right <= b.left || a.bottom <= b.top || a.top >= b.bottom, clearT: x.right <= b.left || x.bottom <= b.top, afterT: a.left >= x.right, below: c.classList.contains('below') }; }")
    pc = lambda: t.js("() => { const c = document.querySelector('#exportSettings .edit-preview .edit-ctrls'), sp = c.querySelector('.pc-speed'), g = c.querySelector('.play-group'); return { compact: c.classList.contains('compact'), speed: sp.textContent, full: getComputedStyle(g).display !== 'none', spShown: getComputedStyle(sp).display !== 'none' }; }")
    gapE = t.js("() => { const c = document.querySelector('#exportSettings .edit-preview .edit-ctrls'), n = c.children[2].getBoundingClientRect(), g = c.querySelector('.play-group').getBoundingClientRect(); return [Math.round(c.getBoundingClientRect().height), Math.abs(g.left - n.right)]; }")
    check(t, "theater mode in 2 Edit: the play panel is 30 px tall and has no empty gap between › and Speed", gapE[0] == 30 and gapE[1] < 1.5, gapE)
    wide = ovl(); wide2 = pc()
    t.page.set_viewport_size({"width": 900, "height": vp["height"]}); time.sleep(0.8)
    narrow = ovl(); narrow2 = pc()
    t.js("() => document.querySelector('#exportSettings .edit-ctrls .pc-speed').click()"); time.sleep(0.2)
    t.js("() => [...document.querySelectorAll('#exportSettings .edit-ctrls .pc-menu button')].find(b => b.textContent === '2.0x').click()"); time.sleep(0.3)
    lb0 = t.js("() => document.querySelector('#exportSettings .edit-ctrls .play-option input').checked")
    t.js("() => document.querySelector('#exportSettings .edit-ctrls .pc-loop').click()"); time.sleep(0.2)
    cmp2 = [pc()["speed"].split(" ")[0], t.js("() => document.querySelector('#exportSettings .edit-ctrls .play-speed').textContent"), t.js("() => document.querySelector('#exportSettings .edit-ctrls .play-option input').checked") != lb0]
    t.js("() => document.querySelector('#exportSettings .edit-ctrls .pc-loop').click()"); time.sleep(0.2)
    t.js("() => document.querySelector('#exportSettings .edit-ctrls .pc-speed').click()"); time.sleep(0.2)
    t.js("() => [...document.querySelectorAll('#exportSettings .edit-ctrls .pc-menu button')].find(b => b.textContent === '1.0x').click()"); time.sleep(0.3)
    t.page.set_viewport_size(vp); time.sleep(0.6)
    check(t, "theater mode in 2 Edit: Original | Edited sits over the photo next to the theater button; in a narrow window the play panel turns compact (speed in one button, Reverse loop as an icon) so that nothing overlaps, and goes back when there is room",
          wide["shown"] and wide["labels"] == ["Original", "Edited"] and wide["afterT"] and wide["clear"] and not wide["below"] and not wide2["compact"] and narrow["clear"] and narrow["clearT"] and narrow2["compact"] and narrow2["speed"].startswith("1.0x") and not narrow2["full"] and ovl()["clear"]
          and cmp2 == ["2.0x", "2.0x", True] and not pc()["compact"], (wide, narrow, wide2, narrow2, cmp2))
    t.js("() => { const c = document.querySelector('#exportSettings .edit-ctrls'); [...c.querySelectorAll('button')].find(b => b.title === 'Slower').click(); }")
    check(t, "Slower: 0.75x", t.js("() => document.querySelector('#exportSettings .edit-ctrls .play-speed').textContent") == "0.75x")
    t.js("() => document.querySelector('#exportSettings .edit-preview .lent-theater-btn').click()")
    time.sleep(0.4)
    # Mandar para o Lightroom pelo bloco
    t.lr_block_button("Edit in Lightroom Classic")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Send as shot")
    check(t, "Edit in Lightroom Classic from the box: In Lightroom", t.wait(lambda: t.edit_tag(s), 15))
    check(t, "the box shows In Lightroom Classic · 4 photos and Done editing", t.wait(lambda: t.js("() => { const b = document.querySelector('#exportSettings .app-pair').parentElement; return !!b && b.textContent.includes('In Lightroom Classic · 4 photos') && b.textContent.includes('Done editing'); }"), 6))
    check(t, "the strip shows LR on the 4 photos", t.js("() => document.querySelectorAll('#exportSettings .export-strip .frame-app:not(.ed)').length") == 4)
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    t.lr.set_edit(ph[0], (220, 80, 40))
    t.lr.export(o, t.project, s)
    check(t, "Export to Stillpoint: the box shows 1 of 4 photos edited", t.wait(lambda: t.js("() => { const b = document.querySelector('#exportSettings .app-pair').parentElement; return !!b && b.textContent.includes('1 of 4 photos edited'); }"), 10))
    check(t, "... ED on photo 01 only", t.wait(lambda: t.js("() => [...document.querySelectorAll('#exportSettings .export-strip > li')].map(li => !!li.querySelector('.frame-app.ed'))") == [True, False, False, False], 5))
    check(t, "... Original / Edited clickable, on Edited", t.js("() => { const v = document.querySelector('#exportSettings .edit-view'); const on = v && v.querySelector('button.on'); return !!on && on.textContent === 'Edited' && ![...v.querySelectorAll('button')].some(b => b.disabled); }"))
    check(t, "... the partial warning", t.js("() => !!document.querySelector('#exportSettings .lr-warn')"))
    # A prévia e a miniatura mostram a editada que chegou (sem precisar fechar e abrir o Export)
    t.page.click("#exportSettings .export-strip > li:nth-child(1)")
    pix = """(sel) => new Promise((done) => { const i = document.querySelector(sel); if (!i || !i.src) return done(null);
      const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(im, 0, 0); done([...x.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data].slice(0, 3)); }; im.onerror = () => done(null); im.src = i.src; })"""
    near = lambda p: p is not None and abs(p[0] - 220) < 30 and abs(p[1] - 80) < 30 and abs(p[2] - 40) < 30
    check(t, "... the large preview shows the edited photo 01 right away", t.wait(lambda: near(t.js(pix, "#exportSettings .edit-preview > img")), 8), t.js(pix, "#exportSettings .edit-preview > img"))
    check(t, "... and so does the thumbnail 01", t.wait(lambda: near(t.js(pix, "#exportSettings .export-strip > li:nth-child(1) img")), 8), t.js(pix, "#exportSettings .export-strip > li:nth-child(1) img"))
    t.js("() => [...document.querySelectorAll('#exportSettings .edit-view button')].find(b => b.textContent === 'Original').click()")
    check(t, "Original: the session shows the originals (Edited tag off)", t.wait(lambda: (t.session(s) or {}).get("showEdited") is False, 5), (t.session(s) or {}).get("showEdited"))
    t.js("() => [...document.querySelectorAll('#exportSettings .edit-view button')].find(b => b.textContent === 'Edited').click()")
    t.wait(lambda: (t.session(s) or {}).get("showEdited") is not False, 5)
    # A sessão inteira foi exportada: saiu do Lightroom. Edit again in Lightroom Classic a manda de novo
    check(t, "the whole session came back: it left Lightroom", t.wait(lambda: not t.edit_tag(s), 10))
    t.lr_block_button("Edit again in Lightroom Classic")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Send as shot")
    check(t, "Edit again in Lightroom Classic: In Lightroom again", t.wait(lambda: t.edit_tag(s), 15))
    t.close_export()
    # Reabrir com a sessão no Lightroom: direto no Edit, nela
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.6)
    check(t, "Export opened again with a session In Lightroom: step 2 · Edit", t.export_step() == "2 Edit", t.export_step())
    check(t, "... on that session", t.js("(n) => { const a = document.querySelector('#exportList li.export-item.active'); return !!a && a.dataset.name === n; }", s))
    t.close_export()
    # A etiqueta In Lightroom da janela principal abre o Export › Edit
    t.js("(n) => document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"] .edit-tag').click()", s)
    time.sleep(0.6)
    check(t, "clicking In Lightroom in the session list opens Export › Edit of the session", t.export_open() and t.export_step() == "2 Edit" and t.js("(n) => { const a = document.querySelector('#exportList li.export-item.active'); return !!a && a.dataset.name === n; }", s))
    t.lr_block_button("Done editing")
    check(t, "Done editing in the box: In Lightroom goes away", t.wait(lambda: not t.edit_tag(s), 10))
    check(t, "... the box shows Edit again in Lightroom Classic", t.wait(lambda: t.js("() => { const b = document.querySelector('#exportSettings .app-pair').parentElement; return !!b && b.textContent.includes('Edit again in Lightroom Classic'); }"), 6))
    t.close_export()


def scenario_export_trash(t, name, photos):
    line("\n== 11. Export: no trash; framing locked after editing; Revert to original; alignment goes to Lightroom")
    s = t.shoot()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.dismiss()
    # Uma foto girada 5 graus no Align photos: o recorte de cada foto vai para o Lightroom com o ângulo
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    t.js("(a) => window.setSessionAlign(a[0], a[1] + ':0.00,0.00,1.00000,5.000,1.00000')", [s, os.path.basename(ph[0])])
    t.wait(lambda: "5.000" in str((t.session(s) or {}).get("align", "")), 5)
    # Só esta sessão marcada (as dos cenários de antes podem estar no Lightroom e também bloqueariam)
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", s)
    time.sleep(0.3)
    t.export_edit(s)
    vis = lambda: t.js("() => { const b = document.getElementById('exportTrashBtn'); return !!b && !!b.offsetParent && b.getBoundingClientRect().width > 0; }")
    check(t, "Edit: no trash in the Export", not vis())
    # Bloqueia enquanto está no Lightroom
    t.lr_block_button("Edit in Lightroom Classic")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Crop to")  # com proporção: as câmeras simuladas têm formas diferentes, e o alinhamento pede uma
    t.wait(lambda: t.edit_tag(s), 15)
    t.wait(lambda: t.js("() => document.getElementById('exportConfirm').disabled"), 6)
    check(t, "while the session is In Lightroom, Outputs → is blocked", t.js("() => document.getElementById('exportConfirm').disabled"))
    check(t, "... and the footer says why", "still in Lightroom Classic" in (t.js("() => document.getElementById('exportCount').textContent") or ""), t.js("() => document.getElementById('exportCount').textContent"))
    # O Lightroom aberto em outro catálogo: o bloco diz qual abrir (decisão do dono, 2026-11-10)
    block = lambda: t.js("() => (document.querySelector('#exportSettings .app-pair').parentElement || {}).textContent || ''")
    check(t, "in the catalog of the session: the box does not name the catalog", "open the catalog" not in block(), block())
    home = t.lr.catalog
    t.lr.catalog = os.path.join(os.path.dirname(home), "Another.lrcat")
    check(t, "Lightroom open on another catalog: the box says which catalog to open",
          t.wait(lambda: "open the catalog " + os.path.splitext(os.path.basename(home))[0] + " to see them" in block(), 12), block())
    t.js("() => document.querySelector('#exportSettings .lr-block .lr-catalog-link').click()")
    opened = lambda: open(os.path.join(t.data, "test-opened.txt")).read() if os.path.exists(os.path.join(t.data, "test-opened.txt")) else ""
    check(t, "... the text is a link that opens that catalog in Lightroom", t.wait(lambda: opened().strip().splitlines()[-1].endswith("| " + home), 6), opened()[-300:])
    t.lr.catalog = home
    check(t, "... back on the catalog of the session: the text goes away", t.wait(lambda: "open the catalog" not in block(), 12), block())
    turned = t.lr.crops.get(ph[0]) or ()
    check(t, "the turned photo goes to Lightroom with its own crop and the angle (5 degrees)", len(turned) == 7 and abs(turned[4] - 5) < 0.01, [list(turned), (t.session(s) or {}).get("align"), sorted(t.lr.crops)[-4:], ph[0]])
    other = t.lr.crops.get(ph[1]) or ()
    check(t, "... and the others with the crop of the common area, no angle", len(other) == 7 and other[4] == 0 and other[:4] != (0.0, 0.0, 1.0, 1.0), list(other))
    step1 = lambda: (t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }"), time.sleep(0.7))
    lock = lambda: t.js("""() => ({ note: (document.querySelector('#exportSettings .lock-note') || {}).textContent || '',
        seg: [...document.querySelectorAll('#exportSettings .segmented button')].some(b => /^(1:1|16:9|As shot)$/.test(b.textContent.trim()) && !b.disabled),
        align: [...document.querySelectorAll('#exportSettings .framing-align-btn')].map(b => b.disabled),
        chip: !!document.querySelector('#exportList li.export-item.active .ratio-tag.chip-locked') })""")
    step1()
    k = lock()
    check(t, "Sessions, while in Lightroom: Framing locked (note, ratio buttons and Align photos off, lock on the chip)",
          k["note"].startswith("Framing locked while this session is in Lightroom Classic") and not k["seg"] and k["align"] == [True] and k["chip"], k)
    t.js("() => { const b = [...document.querySelectorAll('#exportSettings .lock-note button')].find(x => x.textContent.trim() === 'Go to 2 Edit'); b && b.click(); }")
    check(t, "... Go to 2 Edit opens the Edit step", t.wait(lambda: t.js("() => !!document.querySelector('#exportSettings .app-pair').parentElement"), 4))
    t.lr.set_edit(ph[0], (30, 160, 200))
    t.lr.export(o, t.project, s)
    check(t, "after Export to Stillpoint (the session leaves Lightroom): Outputs → works again", t.wait(lambda: not t.js("() => document.getElementById('exportConfirm').disabled"), 12))
    t.wait(lambda: t.js("() => !!document.querySelector('#exportSettings .export-strip .frame-app.ed')"), 8)

    count = lambda: len((t.session(s) or {}).get("photos", []))
    before = count()
    step1()
    k = lock()
    check(t, "Sessions, with an edited photo: Framing locked, and the note says how to unlock",
          k["note"].startswith("Framing locked. 1 photo of this session was edited") and "Revert to original" in k["note"] and not k["seg"] and k["align"] == [True] and k["chip"], k)
    t.export_edit(s)
    # Botão direito: sem Delete photo; Revert to original só na editada
    menu = lambda i: (t.page.click("#exportSettings .export-strip > li:nth-child(%d)" % i, button="right"), time.sleep(0.3),
                      t.js("() => [...document.querySelectorAll('.app-menu button')].map(x => x.textContent.trim()).filter(Boolean)"))[2]
    m1 = menu(1); t.page.keyboard.press("Escape"); time.sleep(0.2)
    m2 = menu(2); t.page.keyboard.press("Escape"); time.sleep(0.2)
    check(t, "right-click on the edited photo: Revert to original…, no Delete photo", any(x.startswith("Revert to original") for x in m1) and not any(x.startswith("Delete") for x in m1), m1)
    check(t, "right-click on a photo with no edit: only Edit just this photo", m2 and not any(x.startswith("Revert") or x.startswith("Delete") for x in m2), m2)
    t.lr_block_button("Revert to original")
    check(t, "Revert to original… asks \"Revert 1 photo to the original?\"", t.wait(lambda: t.dialog_title() == "Revert 1 photo to the original?", 3), t.dialog_title())
    t.dialog_click("Revert to original")
    check(t, "Revert to original: only the edit goes (still %d photos)" % before, t.wait(lambda: (t.session(s) or {}).get("edited", 1) == 0 and count() == before, 8), ((t.session(s) or {}).get("edited"), count()))
    step1()
    k = lock()
    check(t, "... and the Framing unlocks in Sessions", not k["note"] and k["seg"] and k["align"] == [False] and not k["chip"], k)
    t.close_export()
    # Janela principal: foto com editada solta na lixeira da barra de cima também pergunta
    t.lr.set_edit(ph[0], (30, 160, 200))
    t.lr.export(o, t.project, s)
    t.wait(lambda: (t.session(s) or {}).get("edited", 0) >= 1, 10)
    t.wait(lambda: str(t.project_tag(s) or "").startswith("Edited"), 10)  # a página já sabe da editada
    sess = t.session(s) or {}
    first = sorted(sess.get("photos", []), key=lambda x: x["order"])
    if first and first[0].get("edited"):
        t.open_session(s)
        a = t.js("() => { const r = document.querySelector('#sessionGallery .carousel > li:nth-child(1)').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }")
        b = t.js("() => { const r = document.getElementById('trashBtn').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }")
        t.page.mouse.move(a[0], a[1]); t.page.mouse.down()
        t.page.mouse.move(a[0] + 20, a[1] + 10, steps=4); t.page.mouse.move(b[0], b[1], steps=10)
        time.sleep(0.15); t.page.mouse.up(); time.sleep(0.4)
        check(t, "main window: a photo with an edit dropped on the trash asks \"Delete the edit or the photo?\"", t.wait(lambda: t.dialog_title() == "Delete the edit or the photo?", 3), t.dialog_title())
        t.dialog_click("Cancel")
        time.sleep(0.3)
        check(t, "... Cancel: nothing is deleted", len(t.session(s)["photos"]) == len(first) and t.session(s)["edited"] >= 1)
    else:
        check(t, "main window check needs photo 01 with an edit (it came back with ⌘Z)", False, [p.get("edited") for p in first])
    # Janela Project › Edited only: as sessões com alguma foto editada (pedido do dono, 2026-11-10)
    t.dismiss()
    t.js("() => { const b = document.getElementById('projectWindowBtn'); b.classList.remove('hidden'); b.click(); }")
    t.wait(lambda: t.js("() => !document.getElementById('projectOverlay').classList.contains('hidden')"), 5)
    time.sleep(0.4)
    t.js("() => document.getElementById('projectSelectEdited').click()")
    time.sleep(0.4)
    want = sorted(x["name"] for x in t.sessions() if x.get("inProject") and x.get("edited", 0) > 0)
    got = sorted(t.js("() => [...document.querySelectorAll('#projectList li')].filter(li => { const c = li.querySelector('input[type=checkbox]'); return c && c.checked; }).map(li => li.dataset.name)") or [])
    check(t, "Project window › Edited only ticks every session with an edited photo (partly edited too)", want and got == want, (got, want))
    t.js("() => document.getElementById('projectCloseBtn').click()")
    time.sleep(0.3)


def scenario_lightroom_crop(t, name, photos):
    line("\n== 12. Crop adjusted in Lightroom becomes the alignment; an edited file with another shape is not used")
    s = t.shoot()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.dismiss()
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    f2 = os.path.basename(ph[1])
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", s)
    time.sleep(0.3)
    t.export_edit(s)

    def send(first):
        t.lr_block_button("Edit")
        if first and t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
            t.dialog_click("Crop to")
        t.wait(lambda: t.edit_tag(s), 15)
        time.sleep(0.5)

    send(True)
    sent = t.lr.crops.get(ph[1]) or ()
    check(t, "the photo goes to Lightroom with its crop and its size (for the shape check)", len(sent) == 7 and sent[5] > 0 and sent[6] > 0, list(sent))
    if len(sent) != 7:
        return
    align0 = (t.session(s) or {}).get("align", "")
    # A pessoa move o recorte da foto 02 no Lightroom (mesmo tamanho, 3% para o lado que tem espaço) e exporta
    d = 0.03 if sent[2] + 0.03 <= 1 else -0.03
    if not (0 <= sent[0] + d and sent[2] + d <= 1):
        d = 0.0
        moved = (sent[0] + 0.02, sent[1] + 0.02, sent[2] - 0.02, sent[3] - 0.02, 0.0)  # sem espaço para os lados: menor
    else:
        moved = (sent[0] + d, sent[1], sent[2] + d, sent[3], 0.0)
    t.lr.set_edit(ph[1], (40, 150, 210))
    t.lr.export(o, t.project, s, crops={ph[1]: moved})
    check(t, "Export to Stillpoint with the crop moved: the alignment of photo 02 changes in Stillpoint",
          t.wait(lambda: f2 + ":" in str((t.session(s) or {}).get("align", "")) and (t.session(s) or {}).get("align", "") != align0, 12), (t.session(s) or {}).get("align"))
    check(t, "... and the toast says so", t.wait(lambda: "photo 02 aligned from Lightroom" in (t.js("() => document.getElementById('toast').textContent") or ""), 6),
          t.js("() => document.getElementById('toast').textContent"))
    check(t, "... the photo counts as edited (same shape: it is used)", (t.session(s) or {}).get("edited") == 1, (t.session(s) or {}).get("edited"))
    align1 = (t.session(s) or {}).get("align", "")
    # Ida e volta: mandar de novo leva ao Lightroom o mesmo recorte que a pessoa deixou
    t.wait(lambda: not t.edit_tag(s), 10)
    t.export_edit(s)
    send(False)
    back = t.lr.crops.get(ph[1]) or ()
    close = len(back) == 7 and all(abs(back[i] - moved[i]) < 2e-4 for i in range(4)) and abs(back[4]) < 1e-3
    check(t, "Edit again in Lightroom Classic: photo 02 goes with the crop the person left there", close, [list(back), list(moved)])
    t.lr_block_button("Done editing")
    t.wait(lambda: not t.edit_tag(s), 10)
    time.sleep(0.5)
    # Revert to original: o alinhamento volta ao de antes de a foto ir; ⌘Z traz o do Lightroom de volta
    t.lr_block_button("Revert to original")
    t.wait(lambda: t.dialog_title().startswith("Revert 1 photo"), 3)
    t.dialog_click("Revert to original")
    check(t, "Revert to original: the alignment goes back to what it was before the photo went",
          t.wait(lambda: (t.session(s) or {}).get("edited") == 0 and (t.session(s) or {}).get("align", "") == align0, 8), (t.session(s) or {}).get("align"))
    t.undo()
    check(t, "⌘Z: the edited photo and the alignment from Lightroom come back",
          t.wait(lambda: (t.session(s) or {}).get("edited") == 1 and (t.session(s) or {}).get("align", "") == align1, 8), [(t.session(s) or {}).get("align"), align1, (t.session(s) or {}).get("edited")])
    # Um arquivo salvo à mão na pasta Edited com outra proporção: não é usado
    ed = os.path.join(t.project, "Edited", s)
    f3 = os.path.splitext(os.path.basename(ph[2]))[0] + ".jpg"
    want = t.lr.shape(sent)
    wrong = (200, 100) if abs(want[0] / want[1] - 2.0) > 0.2 else (100, 100)
    Image.new("RGB", wrong, (200, 60, 60)).save(os.path.join(ed, f3), quality=85)
    ref = lambda: next((p.get("refused") for p in (t.session(s) or {}).get("photos", []) if p["order"] == 3), None)
    check(t, "a file saved by hand with another shape: photo 03 is marked, not counted as edited",
          t.wait(lambda: bool(ref()), 10) and (t.session(s) or {}).get("edited") == 1, (ref(), (t.session(s) or {}).get("edited")))
    check(t, "... the toast warns", t.wait(lambda: "edited file not used" in (t.js("() => document.getElementById('toast').textContent") or ""), 6),
          t.js("() => document.getElementById('toast').textContent"))
    notices = [f for f in os.listdir(t.lr.bridge) if f.startswith("notice-")]
    text = open(os.path.join(t.lr.bridge, notices[0])).read() if notices else ""
    check(t, "... and a notice goes to Lightroom (photo, shapes)", "photo=" + ph[2] in text and "have=" in text and "want=" in text and "end=1" in text, text)
    t.export_edit(s)
    time.sleep(0.8)
    check(t, "... Edit: the triangle on thumbnail 03", t.wait(lambda: t.js("() => !!document.querySelector('#exportSettings .export-strip > li:nth-child(3) .frame-app.refused')"), 5))
    block = t.js("() => document.querySelector('#exportSettings .app-pair').parentElement.textContent") or ""
    check(t, "... and the line in the Lightroom Classic box", "1 not used" in block and "Photo 03 not used: it is" in block, block)
    # O arquivo certo no lugar: passa a valer
    Image.new("RGB", (max(1, round(want[0] / 4)), max(1, round(want[1] / 4))), (60, 200, 60)).save(os.path.join(ed, f3), quality=85)
    check(t, "the file replaced by one with the right shape: photo 03 is edited, no mark",
          t.wait(lambda: not ref() and (t.session(s) or {}).get("edited") == 2, 10), (ref(), (t.session(s) or {}).get("edited")))
    t.close_export()


def scenario_undo_own_item(t, name, photos):
    line("\n== 13. ⌘Z after deleting a photo brings back only what that action deleted")
    s = t.shoot()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.dismiss()
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    # Só esta sessão marcada no Export (os cenários de antes deixam outras marcadas)
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", s)
    time.sleep(0.3)
    t.edit_in_lightroom(s)
    t.lr.set_edit(ph[0], (30, 160, 200))
    t.lr.export(o, t.project, s)
    t.wait(lambda: (t.session(s) or {}).get("edited") == 1, 12)
    count = lambda: len((t.session(s) or {}).get("photos", []))
    before = count()
    t.open_session(s)
    t.photo_menu(2, "Delete photo 03")
    t.button("Delete")
    check(t, "photo 03 deleted", t.wait(lambda: count() == before - 1, 8), count())
    # Outra coisa da mesma sessão vai para a lixeira depois, sem ser uma ação da janela (como a editada que o
    # Lightroom manda tirar): a editada da foto 01
    t.js("(n) => window.deleteEdits(n)", s)
    check(t, "later, the edit of photo 01 goes to the trash too", t.wait(lambda: (t.session(s) or {}).get("edited") == 0, 8), (t.session(s) or {}).get("edited"))
    t.undo()
    check(t, "⌘Z: photo 03 comes back", t.wait(lambda: count() == before, 8), count())
    time.sleep(1.0)
    check(t, "... and only it (the edit of 01 stays in the trash)", (t.session(s) or {}).get("edited") == 0 and count() == before, ((t.session(s) or {}).get("edited"), count()))
    t.redo()
    check(t, "⌘⇧Z: photo 03 deleted again", t.wait(lambda: count() == before - 1, 8), count())
    t.undo()
    check(t, "⌘Z again: photo 03 back, still only it", t.wait(lambda: count() == before, 8) and (t.session(s) or {}).get("edited") == 0, ((t.session(s) or {}).get("edited"), count()))


def scenario_selection_kept(t, name, photos):
    line("\n== 15. Export selection is kept after closing Stillpoint; a new session comes ticked")
    a = t.shoot()
    t.dismiss()
    if not a:
        check(t, "a new session for this scenario", False)
        return
    # Reorder das fotos da sessão (janela principal e tela cheia): a mesma caixa "Move to" do Reorder cameras (2026-12-20)
    nums = lambda: t.js("() => [...document.querySelectorAll('#sessionGallery .carousel > li')].map(li => { const i = li.querySelector('img'), u = i ? i.src : ''; return u.length + ':' + u.slice(-24); })")
    t.page.keyboard.press("f"); time.sleep(0.8)
    t.wait(lambda: all(not n.startswith("0:") for n in nums()) and len(set(nums())) == len(nums()), 10)
    t.js("() => [...document.querySelectorAll('#sessionGallery .gallery-head button')].find(b => /order of the photos/.test(b.title)).click()"); time.sleep(0.6)
    t.js("() => document.querySelector('#sessionGallery .carousel > li').click()"); time.sleep(0.3)
    before = nums()
    t.page.fill("#sessionMoveTo", "3"); t.page.press("#sessionMoveTo", "Enter"); time.sleep(0.6)
    moved = nums()
    t.js("() => [...document.querySelectorAll('#sessionGallery .gallery-head button')].find(b => b.textContent.trim() === 'Cancel').click()"); time.sleep(0.6)
    t.page.keyboard.press("f"); time.sleep(0.6)
    check(t, "session Reorder (full screen): 'Move to' takes the chosen photo to the typed position, as in Reorder cameras; Cancel leaves the order as it was",
          len(before) >= 3 and moved[:3] == [before[1], before[2], before[0]] and nums() == before, (before, moved, nums()))
    ticked = lambda: t.js("() => [...document.querySelectorAll('#exportList li.export-item')].filter(li => li.querySelector('.export-check input').checked).map(li => li.dataset.name)")
    listed = lambda: t.js("() => [...document.querySelectorAll('#exportList li.export-item')].map(li => li.dataset.name)")
    def open_export():
        t.page.click("#saveBtn")
        t.wait(lambda: t.export_open(), 5)
        time.sleep(0.6)
    open_export()
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", a)
    time.sleep(0.3)
    check(t, "only the one session is ticked", ticked() == [a], ticked())
    before = listed()
    t.close_export()
    time.sleep(0.6)
    t.restart_app()
    t.dismiss()
    open_export()
    check(t, "after opening Stillpoint again: the same sessions are listed", listed() == before, (listed(), before))
    check(t, "after opening Stillpoint again: still only that session ticked", ticked() == [a], ticked())
    t.close_export()
    b = t.shoot()
    t.dismiss()
    open_export()
    check(t, "a new session comes ticked, the others stay as left", sorted(ticked()) == sorted([a, b]), ticked())
    t.js("() => document.getElementById('exportSelectAll').click()")
    time.sleep(0.3)
    t.close_export()
    time.sleep(0.6)
    saved = [l for l in open(os.path.join(t.data, "settings.txt")).read().splitlines() if l.startswith("pref.exportOff=")]
    check(t, "Select all leaves nothing recorded as unticked", saved == ["pref.exportOff={}"], saved)


def scenario_align_undo(t, name, photos):
    line("\n== 16. Undo and redo in Align photos (quick steps, orientation in the middle)")
    s = t.shoot()
    t.dismiss()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.6)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
    time.sleep(0.6)
    t.js("() => [...document.querySelectorAll('#exportSettings .segmented:not(.orient-seg) button')].find(x => x.textContent.trim() === '16:9').click()")
    time.sleep(0.8)
    t.js("() => document.querySelector('#exportSettings .framing-align-btn').click()")
    time.sleep(1.5)
    size = lambda: t.js("() => (document.querySelector('#exportSettings input[aria-label=Size]') || {}).value")
    vert = lambda: t.js("() => { const b = document.querySelectorAll('#exportSettings .orient-seg button')[1]; return !!b && b.classList.contains('on'); }")
    saved = lambda: (t.session(s) or {}).get("align") or ""
    def bigger():
        b = t.page.locator('#exportSettings .align-ctl', has_text="Size").locator("button").nth(1)
        for _ in range(3):
            b.click(modifiers=["Shift"])
            time.sleep(0.25)   # mais depressa do que a gravação volta do app
        time.sleep(0.6)
    bigger()
    check(t, "three steps of Size: 103.0", size() == "103.0", size())
    t.js("() => document.querySelectorAll('#exportSettings .orient-seg button')[1].click()")
    time.sleep(1.2)
    bigger()
    check(t, "vertical, then three more: 106.0", size() == "106.0" and vert(), (size(), vert()))
    def go(keys, want_size, want_vert, label):
        for k in keys:
            (t.undo if k == "u" else t.redo)()
            time.sleep(0.8)
        check(t, label, size() == want_size and vert() == want_vert and ("%.5f" % (float(want_size) / 100)) in saved(), (size(), vert(), saved()))
    go("u", "105.0", True, "undo: one step back (105.0), and it is what is saved")
    go("u", "104.0", True, "undo again: 104.0")
    go("rr", "106.0", True, "redo twice: 106.0")
    go("r", "106.0", True, "redo with nothing left: stays at 106.0")
    go("uuu", "103.0", True, "undo three times: 103.0, still vertical")
    go("u", "103.0", False, "one more undo: back to horizontal")
    go("rr", "104.0", True, "redo twice: vertical and 104.0")
    # Com o cursor dentro da caixa do número: o ⌘Z desfaz o ajuste da foto (decisão do dono, 2026-11-11)
    box = t.page.locator('#exportSettings input[aria-label=Size]')
    box.click(); box.fill("90"); t.page.keyboard.press("Enter")   # o cursor continua na caixa depois do Enter
    time.sleep(0.8)
    check(t, "typing 90 in Size and Enter: the photo is at 90.0", size() == "90.0" and "0.90000" in saved(), (size(), saved()))
    inside = t.js("() => document.activeElement && document.activeElement.classList.contains('align-num')")
    t.undo()
    time.sleep(0.9)
    check(t, "undo with the cursor in a number box: back to 104.0, saved", inside and size() == "104.0" and "1.04000" in saved(), (inside, size(), saved()))
    box = t.page.locator('#exportSettings input[aria-label=Size]')
    box.click(); box.fill("77")
    t.undo()
    time.sleep(0.6)
    check(t, "a number typed and not confirmed: the first undo only drops it", size() == "104.0" and "1.04000" in saved(), (size(), saved()))
    t.js("() => document.activeElement && document.activeElement.blur()")
    time.sleep(0.4)
    check(t, "... and leaving the box changes nothing", size() == "104.0" and "1.04000" in saved(), (size(), saved()))
    t.close_export()


def scenario_flip(t, name, photos):
    line("\n== 17. Flip in Align photos (per photo, Apply to all, undo, and what goes to Lightroom)")
    math = os.path.join(BUILD, "ExporterMathTest")
    if os.path.exists(math):
        out = subprocess.run([math], capture_output=True, text=True)
        for ln in out.stdout.splitlines():
            if ln.startswith(("PASS", "FAIL")):
                check(t, "exporter: " + ln[6:].split("   [")[0], ln.startswith("PASS"), ln)
    else:
        check(t, "the exporter math test was built (ExporterMathTest)", False, math)
    s = t.shoot()
    t.dismiss()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.6)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", s)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
    time.sleep(0.6)
    t.js("() => [...document.querySelectorAll('#exportSettings .segmented:not(.orient-seg) button')].find(x => x.textContent.trim() === '1:1').click()")
    time.sleep(0.8)
    t.js("() => document.querySelector('#exportSettings .framing-align-btn').click()")
    time.sleep(1.8)
    saved = lambda: (t.session(s) or {}).get("align") or ""
    entry = lambda k: dict(x.rsplit(":", 1) for x in saved().split(";") if ":" in x).get(os.path.basename(ph[k]), "")
    flip_of = lambda k: (entry(k).split(",") + ["0"] * 6)[5]
    state = lambda: t.js("""() => ({
        on: [...document.querySelectorAll('#exportSettings .flip-btn')].map(b => b.classList.contains('on')),
        marks: [...document.querySelectorAll('#exportSettings .export-strip .frame')].map(li => !!li.querySelector('.frame-flip')),
        thumbs: [...document.querySelectorAll('#exportSettings .export-strip .frame img')].map(i => i.style.transform),
        stage: (document.querySelector('#exportSettings .align-current img') || {style: {}}).style.transform,
        row: (() => { const r = document.querySelector('#exportSettings .flip-row'), p = document.querySelector('#exportSettings .align-panel'); if (!r) return null;
                      const a = r.getBoundingClientRect(), b = p.getBoundingClientRect(), pair = r.querySelector('.flip-pair').getBoundingClientRect(),
                            ctl = document.querySelector('#exportSettings .align-ctl'), first = ctl.querySelector('button').getBoundingClientRect(), last = [...ctl.querySelectorAll('button')].pop().getBoundingClientRect();
                      return { inside: a.right <= b.right + 0.5, left: Math.round(pair.left - first.left), right: Math.round(pair.right - last.right) }; })() })""")
    st = state()
    check(t, "the Flip row is there, under Rotate, as wide as the − number + above it", st["row"] == {"inside": True, "left": 0, "right": 0}, st["row"])
    check(t, "nothing flipped at first", st["on"] == [False, False] and not any(st["marks"]), st)
    # A foto 01 um passo para a esquerda (Move X −; o Position saiu desta tela em 2026-11-26), depois espelhada na horizontal
    t.page.click("#exportSettings .align-ctl input >> nth=0"); t.page.keyboard.type("-150"); t.page.keyboard.press("Enter")
    time.sleep(0.8)
    moved = entry(0)
    t.page.click("#exportSettings .flip-btn[data-flip=h]")
    time.sleep(0.9)
    st = state()
    check(t, "Flip left to right on photo 01: the button is on, the photo and its thumbnail are mirrored, the thumbnail has the mark",
          st["on"] == [True, False] and "scale(-1, 1)" in st["stage"] and "scale(-1, 1)" in st["thumbs"][0] and st["marks"] == [True, False, False, False], st)
    check(t, "... saved with the flip, and the position did not change", flip_of(0) == "1" and entry(0).split(",")[:4] == moved.split(",")[:4], (moved, entry(0)))
    # Uma foto só espelhada (sem mexer no lugar) é guardada também
    t.page.click("#exportSettings .export-strip > li:nth-child(3)")
    time.sleep(1.2)
    t.page.click("#exportSettings .flip-btn[data-flip=v]")
    time.sleep(0.9)
    st = state()
    check(t, "Flip top to bottom on photo 03 (not moved): saved as a flip only", flip_of(2) == "2" and entry(2).startswith("0.00,0.00,1.00000,0.000") and st["marks"][2] and "scale(1, -1)" in st["stage"], (entry(2), st))
    t.undo()
    time.sleep(0.9)
    check(t, "undo: photo 03 is not flipped anymore, photo 01 still is", flip_of(2) == "0" and flip_of(0) == "1", saved())
    t.redo()
    time.sleep(0.9)
    check(t, "redo: flipped again", flip_of(2) == "2", saved())
    # Apply to all: todas com o espelhamento da foto aberta (a 03: na vertical)
    t.page.click("#exportSettings .flip-all")
    time.sleep(0.9)
    st = state()
    check(t, "Apply to all: the four photos get the flip of photo 03", [flip_of(k) for k in range(4)] == ["2"] * 4 and all(st["marks"]), (saved(), st["marks"]))
    check(t, "... photo 01 keeps where it was moved to", entry(0).split(",")[:4] == moved.split(",")[:4], (moved, entry(0)))
    check(t, "... and the toast says so", "Flip of photo 03 on the 4 photos" in (t.js("() => document.getElementById('toast').textContent") or ""), t.js("() => document.getElementById('toast').textContent"))
    t.undo()
    time.sleep(0.9)
    check(t, "undo of Apply to all: back to photo 01 left to right and photo 03 top to bottom", [flip_of(k) for k in range(4)] == ["1", "0", "2", "0"], saved())
    # Os dois sentidos na foto 02 (a que tem a etiqueta 16:9): a marca tem um ícone só e não encosta na etiqueta
    t.page.click("#exportSettings .export-strip > li:nth-child(2)")
    time.sleep(1.2)
    t.page.click("#exportSettings .flip-btn[data-flip=h]")
    time.sleep(0.9)
    t.page.click("#exportSettings .flip-btn[data-flip=v]")
    time.sleep(0.9)
    both = t.js("""() => { const li = document.querySelectorAll('#exportSettings .export-strip .frame')[1], m = li.querySelector('.frame-flip'), r = li.querySelector('.frame-ratio');
        if (!m) return null; const a = m.getBoundingClientRect(), b = r ? r.getBoundingClientRect() : null;
        return { icons: m.querySelectorAll('svg').length, title: m.title, gap: b ? Math.round(b.left - a.right) : 99 }; }""")
    check(t, "flipped both ways: the thumbnail mark is one icon and stays clear of the 16:9 tag", flip_of(1) == "3" and both and both["icons"] == 1 and both["title"] == "Flipped both ways" and both["gap"] >= 2, both)
    t.js("() => [...document.querySelectorAll('#exportSettings .align-resets button')].find(b => b.textContent.trim() === 'Reset photo').click()")
    time.sleep(0.9)
    t.page.click("#exportSettings .export-strip > li:nth-child(3)")
    time.sleep(1.2)
    t.js("() => [...document.querySelectorAll('#exportSettings .align-resets button')].find(b => b.textContent.trim() === 'Reset photo').click()")
    time.sleep(0.9)
    check(t, "Reset photo takes the flip off too (photo 03)", flip_of(2) == "0" and flip_of(0) == "1", saved())
    # Para o Lightroom a foto vai sem espelhar: o recorte da 01 é o do outro lado do espelho
    dx = float(entry(0).split(",")[0])
    t.js("() => document.getElementById('exportConfirm').click()")  # Done aligning
    time.sleep(0.8)
    t.export_edit(s)
    t.lr_block_button("Edit")
    t.wait(lambda: t.edit_tag(s), 15)
    time.sleep(0.5)
    sent = t.lr.crops.get(ph[0]) or ()
    from PIL import Image
    with Image.open(ph[0]) as im:
        w, h = im.size
    with Image.open(ph[1]) as im:
        w2, h2 = im.size
    side = min(w, h, w2, h2)   # o canvas 1:1: o maior quadrado que cabe em todas as fotos
    want_left = (w / 2 - side / 2 + dx) / w   # espelhada: o deslocamento troca de sinal
    plain_left = (w / 2 - side / 2 - dx) / w
    check(t, "photo 01 was moved off centre (so the mirror shows in the crop)", abs(dx) > 1, dx)
    check(t, "Lightroom gets photo 01 not mirrored: the crop is the mirror of the Stillpoint one", len(sent) == 7 and abs(sent[0] - want_left) < 0.002 and abs(sent[0] - plain_left) > 0.01,
          (list(sent), want_left, plain_left))
    # A editada volta sem mexer no recorte: a foto continua espelhada no Stillpoint
    t.lr.set_edit(ph[0], (40, 150, 210))
    t.lr.export(o, t.project, s)
    t.wait(lambda: (t.session(s) or {}).get("edited", 0) >= 1, 12)
    time.sleep(1.0)
    check(t, "after Export to Stillpoint the photo is edited and still flipped", (t.session(s) or {}).get("edited", 0) >= 1 and flip_of(0) == "1", saved())
    # ... e movendo o recorte no Lightroom, o alinhamento que volta continua espelhado
    d = 0.02 if sent[2] + 0.02 <= 1 else -0.02
    t.export_edit(s)
    t.lr_block_button("Edit")
    t.wait(lambda: t.edit_tag(s), 15)
    time.sleep(0.5)
    sent = t.lr.crops.get(ph[0]) or sent
    t.lr.set_edit(ph[0], (50, 150, 210))
    t.lr.export(o, t.project, s, crops={ph[0]: (sent[0] + d, sent[1], sent[2] + d, sent[3], sent[4])})
    time.sleep(2.5)
    new_dx = float((entry(0).split(",") + ["0"])[0] or 0)
    check(t, "crop moved in Lightroom on a flipped photo: the alignment moves the mirrored way and stays flipped",
          flip_of(0) == "1" and abs((new_dx - dx) - d * w) < 1.5, (dx, new_dx, d * w, entry(0)))
    t.close_export()


def scenario_orientation(t, name, photos):
    line("\n== 14. Orientation of the aspect ratio (Horizontal / Vertical)")
    s = t.shoot()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    t.dismiss()
    o = t.originals(s)
    ph = sorted(os.path.join(o, f) for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.js("() => document.getElementById('exportUnselectAll').click()")
    t.js("(n) => document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .export-check input').click()", s)
    time.sleep(0.3)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
    time.sleep(0.6)
    ratios = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .ratio-group .segmented:not(.orient-seg) button')].map(b => b.textContent.trim() + (b.classList.contains('on') ? '*' : ''))")
    orient = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .orient-seg button')].map(b => (b.classList.contains('on') ? 'on' : 'off') + (b.disabled ? ' disabled' : ''))")
    chip = lambda: t.js("(n) => (document.querySelector('#exportList li.export-item[data-name=\"' + n + '\"] .ratio-tag') || {}).textContent || ''", s)
    pick = lambda label: t.js("(l) => [...document.querySelectorAll('#exportSettings .ratio-group .segmented:not(.orient-seg) button')].find(b => b.textContent.trim() === l).click()", label)
    check(t, "Framing: the aspect ratios have no As shot", "As shot" not in [x.rstrip("*") for x in ratios()] and len(ratios()) == 4, ratios())
    pick("3:2")
    time.sleep(0.8)
    check(t, "3:2 on photos lying down: Horizontal is lit", t.wait(lambda: orient() == ["on", "off"], 6), orient())
    check(t, "... the session keeps 3:2 with no orientation written (it follows the photos)", (t.session(s) or {}).get("crop", "").startswith("3:2|"), (t.session(s) or {}).get("crop"))
    t.js("() => document.querySelectorAll('#exportSettings .orient-seg button')[1].click()")
    check(t, "Vertical: the list becomes 2:3, 3:4, 9:16, 1:1 with 2:3 chosen", t.wait(lambda: ratios() == ["2:3*", "3:4", "9:16", "1:1"], 6), ratios())
    check(t, "... Vertical is lit", orient() == ["off", "on"], orient())
    check(t, "... the session is saved as 3:2/v", t.wait(lambda: (t.session(s) or {}).get("crop", "").startswith("3:2/v|"), 6), (t.session(s) or {}).get("crop"))
    check(t, "... the tag in the list says 2:3", t.wait(lambda: chip().startswith("2:3"), 6), chip())
    frame = t.js("() => { const r = document.querySelector('#exportSettings .crop-frame').getBoundingClientRect(); return [r.width, r.height]; }")
    check(t, "... the frame in the preview stands up (2:3)", frame[1] > 0 and abs(frame[0] / frame[1] - 2 / 3) < 0.02, frame)
    pick("1:1")
    time.sleep(0.6)
    check(t, "1:1: the orientation buttons go off", orient() == ["off disabled", "off disabled"], orient())
    pick("2:3")
    time.sleep(0.6)
    check(t, "back to 2:3: Vertical is still the choice", orient() == ["off", "on"] and (t.session(s) or {}).get("crop", "").startswith("3:2/v|"), (orient(), (t.session(s) or {}).get("crop")))
    # Align photos tem os mesmos dois botões
    t.js("() => document.querySelector('#exportSettings .framing-align-btn').click()")
    check(t, "Align photos: the two orientation buttons are there, Vertical lit", t.wait(lambda: orient() == ["off", "on"], 6), orient())
    canvas = lambda: t.js("() => (document.querySelector('#exportSettings').textContent.match(/Canvas \\d+ × \\d+ px \\(([^)]+)\\)/) || [])[1] || ''")
    check(t, "... and the canvas is named 2:3", t.wait(lambda: canvas() == "2:3", 6), canvas())
    t.js("() => document.querySelectorAll('#exportSettings .orient-seg button')[0].click()")
    check(t, "... Horizontal there: the session is saved as 3:2/h", t.wait(lambda: (t.session(s) or {}).get("crop", "").startswith("3:2/h|"), 6), (t.session(s) or {}).get("crop"))
    t.js("() => document.querySelectorAll('#exportSettings .orient-seg button')[1].click()")
    t.wait(lambda: (t.session(s) or {}).get("crop", "").startswith("3:2/v|"), 6)
    t.js("() => document.getElementById('exportConfirm').click()")  # Done aligning
    time.sleep(0.8)
    # No Lightroom: cada foto vai com o recorte em pé, e a editada em pé é aceita
    t.export_edit(s)
    t.lr_block_button("Edit")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Send")
    t.wait(lambda: t.edit_tag(s), 15)
    time.sleep(0.5)
    sent = t.lr.crops.get(ph[0]) or ()
    shape = t.lr.shape(sent) if len(sent) == 7 else (0, 1)
    check(t, "Edit in Lightroom Classic: photo 01 goes with a standing 2:3 crop", abs(shape[0] / shape[1] - 2 / 3) < 0.01, [list(sent), shape])
    title = next((v for k, v in t.lr.framing.items()), None)
    check(t, "... and the request names it 2:3", "2:3" in list(t.lr.framing.values()), list(t.lr.framing.values())[-3:])
    t.lr.set_edit(ph[0], (30, 160, 200))
    t.lr.export(o, t.project, s)
    check(t, "the edited photo comes back standing and is used (Edited 1, not refused)",
          t.wait(lambda: (t.session(s) or {}).get("edited") == 1, 12) and not any(p.get("refused") for p in (t.session(s) or {}).get("photos", [])),
          [(t.session(s) or {}).get("edited"), [p.get("refused") for p in (t.session(s) or {}).get("photos", [])]])
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.8)
    check(t, "with an edited photo the orientation is locked too", orient() == ["off disabled", "on disabled"], orient())
    t.close_export()
    time.sleep(0.8)
    tip = t.js("(n) => { const g = document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"] .ratio-tag.mixed'); return g ? g.dataset.itip : null; }", s)
    check(t, "main window: the Mixed ratios note names the crop standing (2:3), not 3:2", bool(tip) and "Crop on export: 2:3 (keeps" in tip, tip)


def scenario_rig_state(t, name, photos):
    line("\n== 18. The project keeps the rig: Bullet time panel, camera order and camera settings")
    rig_file = os.path.join(t.project, "stillpoint-rig.json")
    changed_file = t.env["STILLPOINT_TEST_CAMERAS"]
    def rig():
        try:
            with open(rig_file) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}
    cam = lambda serial: next((c for c in rig().get("cameras", []) if c["serial"] == serial), {"settings": {}})
    value = lambda serial, key: cam(serial)["settings"].get(key, {}).get("value")
    on_screen = lambda: t.js("() => [...document.querySelectorAll('#cameraList li.camera, #cameras li.camera, li.camera')].map(li => (li.textContent.match(/(SL3|T7)_\\d+/) || [''])[0])")
    panel = lambda: t.js("() => ['countdown', 'sessions', 'downloadWait'].map(id => document.getElementById(id).value)")
    toast = lambda: t.js("() => { const x = document.getElementById('toast'); return x.classList.contains('hidden') ? '' : x.querySelector('.toast-text').textContent; }")
    # A grade (layout R2): uma célula por ajuste diferente → "número|câmera|coluna|valor na câmera|valor no projeto"
    rows = lambda: t.js("() => [...document.querySelectorAll('#dialogOverlay .rig-diff tbody td.diff')].map(td => [td.parentElement.children[0].textContent, td.parentElement.children[1].textContent, td.dataset.setting, td.querySelector('s').textContent, td.querySelector('.proj').textContent].join('|'))")
    # As câmeras não conectadas (bloco M2): o título e um quadro por câmera
    lines = lambda: t.js("() => [...document.querySelectorAll('#dialogOverlay .rig-diff .rig-missing-title, #dialogOverlay .rig-diff .rig-miss-cam')].map(p => p.textContent)")
    text = lambda: t.js("() => document.getElementById('dialogText').textContent")
    TITLE = "The cameras are not as this project left them"
    def set_input(id_, v):
        t.js("([id, v]) => { const d = document.getElementById(id); d.value = v; d.dispatchEvent(new Event('input')); d.dispatchEvent(new Event('change')); d.dispatchEvent(new Event('blur')); }", [id_, v])
    def restart(cameras=4, changed=""):
        t.dismiss()
        t.env["STILLPOINT_FAKE_CAMERAS"] = str(cameras)
        if changed:
            with open(changed_file, "w") as f:
                f.write(changed)
        t.restart_app()

    t.dismiss()
    t.wait(lambda: len(rig().get("cameras", [])) == 4, 15)
    check(t, "the project took the cameras as they are, without asking", len(rig().get("cameras", [])) == 4 and rig().get("order") == ["fake1", "fake2", "fake3", "fake4"] and t.dialog_title() != TITLE, rig().get("order"))

    # O painel Bullet time
    set_input("countdown", "3")
    t.wait(lambda: rig().get("panel", {}).get("countdown") == 3, 5)
    p = rig().get("panel", {})
    check(t, "a change in the Bullet time panel goes to the project right away", p.get("countdown") == 3 and p.get("sessions") == 1 and "timing" in p, p)

    # Uma configuração de câmera e a ordem
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '100')")
    t.wait(lambda: value("fake1", "iso") == 100, 8)
    check(t, "a camera setting changed in Stillpoint goes to the project", value("fake1", "iso") == 100 and cam("fake1")["settings"]["iso"]["label"] == "ISO 100", cam("fake1"))
    t.js("() => window.setOrder('T7_1', 'SL3_1', 'SL3_2', 'T7_2')")
    t.wait(lambda: rig().get("order") == ["fake2", "fake1", "fake3", "fake4"], 8)
    check(t, "the camera order changed by hand goes to the project", rig().get("order") == ["fake2", "fake1", "fake3", "fake4"], rig().get("order"))

    # Fechar e abrir o Stillpoint: as câmeras (de mentira) voltam ao padrão, o Project tem ISO 100 na SL3_1
    before = open(rig_file).read()
    restart()
    asked = t.wait(lambda: t.dialog_title() == TITLE, 20)
    check(t, "opening again with a camera changed: Stillpoint asks before touching the cameras", bool(asked), t.dialog_title())
    check(t, "... the text counts the cameras", text() == PROJECT + " was saved with other settings on 1 of the 4 cameras connected now.", text())
    check(t, "... one row: the camera, the setting, how it is now and how the project has it", rows() == ["02|SL3_1|ISO|400|100"], rows())
    check(t, "... the two buttons of the approved layout", t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent.trim())") == ["Keep the cameras as they are", "Apply the project settings"])
    check(t, "the Bullet time panel comes back as the project left it", panel()[0] == "3", panel())
    check(t, "the cameras come back in the order of the project", on_screen()[:4] == ["T7_1", "SL3_1", "SL3_2", "T7_2"], on_screen())
    try:
        t.page.screenshot(path=os.path.join(BUILD, "rig-dialog.png"))
    except Exception:  # noqa: BLE001
        pass
    t.dialog_click("Keep the cameras as they are")
    time.sleep(4)
    check(t, "Keep the cameras as they are: the project file does not change", open(rig_file).read() == before)
    check(t, "... and Stillpoint does not ask again while the project stays open", t.dialog_title() != TITLE, t.dialog_title())
    # O Keep não é um passo do desfazer (decisão do dono, 2026-12-20, no lugar da de 2026-11-11): ⌘Z não reabre a pergunta
    t.undo(); time.sleep(1.5)
    check(t, "undo after Keep the cameras as they are: the question does not come back (Keep is not an undo step) and the project stays as it was",
          t.dialog_title() != TITLE and open(rig_file).read() == before, t.dialog_title())
    t.dismiss(); t.redo(); time.sleep(1.0); t.dismiss()
    t.js("() => window.setCameraSetting('SL3_1', 'tv', '200')")
    t.wait(lambda: value("fake1", "tv") == 200, 8)
    check(t, "... what is changed afterwards is saved; the difference that was kept is not", value("fake1", "tv") == 200 and value("fake1", "iso") == 100, cam("fake1"))

    # De novo, agora com Apply; a T7_2 de mentira foi mexida no corpo (ISO 800) e não aceita o ISO de volta
    restart(changed="T7_2 iso 800\n")
    asked = t.wait(lambda: t.dialog_title() == TITLE, 20)
    check(t, "next time the project opens, Stillpoint asks again", bool(asked) and len(rows()) == 3 and "on 2 of the 4 cameras" in text(), (rows(), text()))
    t.dialog_click("Apply the project settings")
    said = t.wait(lambda: toast().startswith("Project settings applied") and toast(), 15)
    check(t, "Apply the project settings: the toast counts the cameras and says what a camera refused", said == "Project settings applied to 1 camera · 1 setting not accepted", said)
    time.sleep(1.5)
    check(t, "... the project keeps its value for the refused setting", value("fake4", "iso") == 400 and value("fake1", "iso") == 100 and value("fake1", "tv") == 200, (cam("fake4"), cam("fake1")))
    # (as câmeras receberam mesmo: uma mudança qualquer faz o app reler; se a SL3_1 não estivesse em ISO 100, o Project mudaria)
    t.js("() => window.readCameraSettings()")
    time.sleep(2)
    check(t, "... and the cameras really got the project values", value("fake1", "iso") == 100 and value("fake1", "tv") == 200 and t.dialog_title() != TITLE, cam("fake1"))

    # Uma câmera do Project desligada e outra diferente: o aviso traz a linha da que falta
    restart(cameras=3)
    asked = t.wait(lambda: t.dialog_title() == TITLE, 20)
    check(t, "a camera not connected and another one changed: the dialog says both", bool(asked) and "on 1 of the 3 cameras" in text() and
          lines() == ["Not connected · 1 camera of this project", "04T7_2"], (text(), lines()))
    t.dialog_click("Keep the cameras as they are")
    time.sleep(4)
    check(t, "... and the warning toast does not repeat what the dialog said", not toast().startswith("The rig is not"), toast())

    # Uma câmera do Project desligada e as outras iguais: só o recado âmbar
    same = "SL3_1 iso 100\nSL3_1 tv 200\n"
    restart(cameras=3, changed=same)
    said = t.wait(lambda: toast().startswith("The rig is not") and toast(), 20)
    check(t, "a camera of the project not connected, nothing to apply: only the warning toast", said == "The rig is not the one of this project · T7_2 not connected" and t.dialog_title() != TITLE, (said, t.dialog_title()))
    check(t, "... it is a warning (amber)", t.js("() => document.getElementById('toast').classList.contains('kind-warn')"))
    check(t, "... the missing camera keeps its place in the project", rig().get("order") == ["fake2", "fake1", "fake3", "fake4"] and len(rig().get("cameras", [])) == 4, rig().get("order"))
    check(t, "... and the others close the gap on screen", on_screen()[:3] == ["T7_1", "SL3_1", "SL3_2"], on_screen())

    # Uma câmera nova: fica como está, entra no fim
    restart(cameras=5, changed=same)
    said = t.wait(lambda: toast().startswith("The rig is not") and toast(), 20)
    fifth = (on_screen() + [""] * 5)[4]
    check(t, "a camera the project does not know: the warning toast names it", bool(said) and said.endswith(" is new") and "not connected" not in said, said)
    check(t, "... it goes to the end, the missing one back to its place", on_screen()[:4] == ["T7_1", "SL3_1", "SL3_2", "T7_2"] and fifth != "", on_screen())
    t.wait(lambda: len(rig().get("cameras", [])) == 5, 8)
    check(t, "... and the project now knows it", len(rig().get("cameras", [])) == 5 and rig().get("order") == ["fake2", "fake1", "fake3", "fake4", "fake5"], rig().get("order"))

    # Sem Project: padrão de fábrica e a ordem em que as câmeras conectaram; nada é gravado
    before = open(rig_file).read()
    t.js("() => window.projectClose()")
    t.wait(lambda: panel() == ["0", "1", "10"], 8)
    check(t, "closing the project: the Bullet time panel goes to the factory default", panel() == ["0", "1", "10"], panel())
    t.wait(lambda: on_screen()[:2] == ["SL3_1", "T7_1"], 8)
    check(t, "... the cameras go back to the order they connected in", on_screen()[:4] == ["SL3_1", "T7_1", "SL3_2", "T7_2"], on_screen())
    set_input("countdown", "7")
    t.js("() => window.setCameraSetting('SL3_2', 'av', '110')")
    time.sleep(2.5)
    check(t, "... and nothing done without a project is written to it", open(rig_file).read() == before and t.dialog_title() != TITLE)
    # Abrir o Project de novo: a SL3_2 ficou diferente (f/11 na câmera, f/8 no Project)
    t.js("(f) => window.projectOpen(f)", t.project)
    asked = t.wait(lambda: t.dialog_title() == TITLE, 20)
    check(t, "opening the project again: the panel is the project's, and Stillpoint asks about the camera changed meanwhile", bool(asked) and panel()[0] == "3" and
          len(rows()) == 1 and rows()[0].endswith("|SL3_2|Aperture|f/11|f/8"), (panel(), rows()))
    check(t, "... with the cameras in the order of the project again", on_screen()[:4] == ["T7_1", "SL3_1", "SL3_2", "T7_2"], on_screen())
    t.dialog_click("Apply the project settings")
    said = t.wait(lambda: toast().startswith("Project settings applied") and toast(), 15)
    check(t, "... Apply: one camera, nothing refused", said == "Project settings applied to 1 camera", said)
    # ⌘Z do Apply: a câmera volta ao que tinha e o Project não muda; ⇧⌘Z aplica de novo
    time.sleep(1.5)
    applied = open(rig_file).read()
    def reopen():
        t.js("() => window.projectClose()")
        time.sleep(1.5)
        t.js("(f) => window.projectOpen(f)", t.project)
    t.undo()
    kind = lambda k: t.js("(k) => document.getElementById('toast').classList.contains('kind-' + k)", k)
    said = t.wait(lambda: kind("undo") and toast().startswith("Apply the project settings") and toast(), 10)
    time.sleep(2)
    check(t, "undo after Apply the project settings: the toast says so and the project does not change", said == "Apply the project settings (1 camera)" and open(rig_file).read() == applied and t.dialog_title() != TITLE, said)
    reopen()
    asked = t.wait(lambda: t.dialog_title() == TITLE, 20)
    check(t, "... the camera is back to what it had (opening the project again asks the same)", bool(asked) and len(rows()) == 1 and rows()[0].endswith("|SL3_2|Aperture|f/11|f/8"), rows())
    t.dialog_click("Apply the project settings")
    t.wait(lambda: toast().startswith("Project settings applied"), 15)
    time.sleep(1.5)
    t.undo()
    t.wait(lambda: kind("undo") and toast().startswith("Apply the project"), 10)
    time.sleep(1.5)
    t.redo()
    said = t.wait(lambda: kind("redo") and toast().startswith("Apply the project settings") and toast(), 10)
    time.sleep(2)
    reopen()
    time.sleep(6)
    check(t, "redo: the project settings are applied again (opening the project again asks nothing)", bool(said) and t.dialog_title() != TITLE and open(rig_file).read() == applied, (said, t.dialog_title()))
    # Deixa como estava para o que vier depois
    set_input("countdown", "0")
    t.js("() => window.setOrder('SL3_1', 'T7_1', 'SL3_2', 'T7_2', '" + fifth + "')")
    time.sleep(1.5)
    restart(changed="SL3_1 iso 100\nSL3_1 tv 200\n")
    time.sleep(3)
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '400')")
    t.js("() => window.setCameraSetting('SL3_1', 'tv', '125')")
    time.sleep(2)


def scenario_photoshop(t, name, photos):
    line("\n== 19. Edit in Photoshop: working copy, save, the PS mark, RAW and Lightroom dialogs")
    import struct
    from PIL import Image
    def tiff_info(path):
        """Largura, altura e bits por cor de um TIFF simples (o que o Stillpoint grava)."""
        with open(path, "rb") as f:
            d = f.read(4096)
        if d[:4] != b"II*\x00":
            return None
        ifd = struct.unpack_from("<I", d, 4)[0]
        n = struct.unpack_from("<H", d, ifd)[0]
        out = {}
        for i in range(n):
            tag, typ, count, value = struct.unpack_from("<HHII", d, ifd + 2 + i * 12)
            if tag in (256, 257):
                out[tag] = value
            if tag == 258:
                out[258] = struct.unpack_from("<H", d, value)[0] if count > 2 else value & 0xFFFF
            if tag == 34675:
                out["icc"] = count
        return out.get(256), out.get(257), out.get(258), out.get("icc", 0)
    opened = lambda: [l for l in open(os.path.join(t.data, "test-opened.txt")).read().splitlines() if "Photoshop" in l] if os.path.exists(os.path.join(t.data, "test-opened.txt")) else []
    toast = lambda: t.js("() => { const x = document.getElementById('toast'); return x.classList.contains('hidden') ? '' : x.querySelector('.toast-text').textContent; }")
    block = lambda: t.js("() => { const b = document.querySelector('#exportSettings .ps-block'); return b ? { state: (b.querySelector('.lr-state') || {}).textContent || '', buttons: [...b.querySelectorAll('.lr-actions button')].map(x => x.textContent.trim()), tip: !!b.querySelector('.lr-head .info-tip'), notes: b.querySelectorAll('.export-note').length } : null; }")
    marks = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .export-strip > li')].map(li => [...li.querySelectorAll('.frame-app')].map(b => b.querySelector('.edit-dot') ? b.textContent.trim().toLowerCase() : b.textContent.trim()).join('+'))")  # (âmbar em minúsculas, verde em maiúsculas)
    def pick(k):
        t.page.click("#exportSettings .export-strip > li:nth-child(%d)" % k)
        time.sleep(0.5)
    def ps_button(starts):
        return t.js("(s) => { const b = [...document.querySelectorAll('#exportSettings .ps-block button')].find(x => x.textContent.trim().startsWith(s)); if (!b) return false; b.click(); return true; }", starts)
    def save_as_photoshop(path, color, size=None):
        """O que o ⌘S do Photoshop faz: troca o arquivo, no mesmo lugar (aqui um TIFF de 8 bits de uma cor só)."""
        w, h, _, _ = tiff_info(path) if size is None else (size[0], size[1], 0, 0)
        time.sleep(1.1)
        Image.new("RGB", (w, h), color).save(path, format="TIFF")
    pix = """(sel) => new Promise((done) => { const i = document.querySelector(sel); if (!i || !i.src) return done(null);
      const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(im, 0, 0); done([...x.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data].slice(0, 3)); }; im.onerror = () => done(null); im.src = i.src; })"""
    near = lambda p, c: p is not None and all(abs(p[i] - c[i]) < 30 for i in range(3))

    t.dismiss()
    t.close_export()
    s = t.shoot()
    t.dismiss()
    if not s:
        check(t, "a new session for this scenario", False)
        return
    edited_dir = os.path.join(t.project, "Edited", s)
    o = t.originals(s)
    files = sorted(f for f in os.listdir(o) if not f.startswith(".") and f != "session.json")
    copy3 = os.path.join(edited_dir, os.path.splitext(files[2])[0] + ".tif")
    t.export_edit(s)
    t.js("() => document.activeElement && document.activeElement.blur()")
    t.page.keyboard.press(" ")   # (pausa a prévia: a foto selecionada fica parada)
    time.sleep(0.3)
    pick(3)

    # Os dois blocos compactos (pedido do dono): a explicação num "?", sem legenda embaixo
    b = block()
    check(t, "2 Edit has a Photoshop box under Lightroom Classic, with the button of the selected photo", bool(b) and b["buttons"] == ["Edit photo 03 in Photoshop"] and b["state"] == "", b)
    check(t, "... compact: the explanation is in a ? next to the title, no caption under the buttons", bool(b) and b["tip"] and b["notes"] == 0, b)
    check(t, "... the Lightroom Classic box too", t.js("() => { const b = document.querySelector('#exportSettings .app-pair .lr-block:not(.ps-block)'); return !!b.querySelector('.lr-head .info-tip') && b.querySelectorAll('.export-note').length === 0; }"))
    pick(1)
    check(t, "the button follows the selected photo", block()["buttons"] == ["Edit photo 01 in Photoshop"], block())
    pick(3)
    t.page.click("#exportSettings .export-strip > li:nth-child(3)", button="right")
    time.sleep(0.3)
    items = t.js("() => [...document.querySelectorAll('.app-menu button')].map(b => b.textContent.trim())")
    t.page.keyboard.press("Escape")
    check(t, "right-click on a photo: Edit just this photo in Photoshop", "Edit just this photo in Photoshop" in items, items)

    # Abrir: a cópia de trabalho (TIFF de 16 bits, com o perfil), a marca PS, e a foto ainda não conta como editada
    before = len(opened())
    ps_button("Edit photo 03 in Photoshop")
    t.wait(lambda: os.path.exists(copy3), 10)
    info = tiff_info(copy3) if os.path.exists(copy3) else None
    w0, h0 = Image.open(os.path.join(o, files[2])).size
    check(t, "Edit photo 03 in Photoshop: a working copy in the Edited folder, with the photo's name", bool(info), os.listdir(edited_dir) if os.path.isdir(edited_dir) else None)
    check(t, "... a 16-bit TIFF with a colour profile, cut to the ratio of the session (3:2, the one of most photos)", bool(info) and info[2] == 16 and info[3] > 100 and abs(info[0] / info[1] - 1.5) < 0.01 and info[0] <= w0, (info, (w0, h0)))
    t.wait(lambda: len(opened()) > before, 5)
    check(t, "... Photoshop is asked to open that file", len(opened()) > before and opened()[-1].endswith(os.path.basename(copy3)) and "Adobe Photoshop 2026.app" in opened()[-1], opened()[-1:] )
    t.wait(lambda: "ps" in marks()[2], 8)
    b = block()
    check(t, "... PS on the thumbnail, no ED: it is not an edited photo yet", marks()[2] == "ps" and t.session(s)["edited"] == 0, (marks(), t.session(s)["edited"]))
    check(t, "... the box says it waits for the save, with Open photo 03 again and Cancel", bool(b) and b["state"] == "Photo 03 sent to Photoshop · save there (⌘S) to bring it back" and b["buttons"] == ["Open photo 03 again", "Cancel"], b)

    # Cancel: a marca sai e a cópia é apagada
    ps_button("Cancel")
    t.wait(lambda: not os.path.exists(copy3), 8)
    t.wait(lambda: marks()[2] == "", 8)
    check(t, "Cancel: the working copy is removed and the PS mark goes away", not os.path.exists(copy3) and marks()[2] == "" and block()["buttons"] == ["Edit photo 03 in Photoshop"], (marks(), block()))

    # De novo, e agora o Photoshop salva
    ps_button("Edit photo 03 in Photoshop")
    t.wait(lambda: os.path.exists(copy3) and "ps" in marks()[2], 10)
    save_as_photoshop(copy3, (40, 90, 200))
    said = t.wait(lambda: toast().startswith("Photo 03 edited in Photoshop") and toast(), 15)
    check(t, "saving in Photoshop: the toast says the photo was edited", bool(said), toast())
    t.wait(lambda: marks()[2] == "PS", 8)
    b = block()
    check(t, "... ED on the thumbnail, with a still PS next to it (edited in Photoshop); the session counts 1 edited photo", marks()[2] == "PS" and t.session(s)["edited"] == 1 and
          t.js("() => { const b = document.querySelector('#exportSettings .export-strip > li:nth-child(3) .frame-app.ps-done'); return !!b && !b.classList.contains('live') && !b.querySelector('.edit-dot'); }"), (marks(), t.session(s)["edited"]))
    check(t, "... the box: Photo 03 edited in Photoshop, Edit photo 03 again in Photoshop", bool(b) and b["state"] == "Photo 03 edited in Photoshop" and b["buttons"] == ["Edit photo 03 again in Photoshop"], b)
    check(t, "... the Edited photos strip, above the two programs, counts it, has Revert to original… and the framing line", t.js("() => { const b = document.querySelector('#exportSettings .ed-strip'); return !!b && b.querySelector('.lr-title').textContent === 'Edited photos' && b.textContent.includes('1 of 4 photos edited') && [...b.querySelectorAll('button')].some(x => x.textContent.trim() === 'Revert to original…') && [...b.querySelectorAll('.export-note')].some(n => n.textContent.startsWith('Framing locked (')) && b.compareDocumentPosition(document.querySelector('#exportSettings .app-pair')) & Node.DOCUMENT_POSITION_FOLLOWING; }"))
    check(t, "... Lightroom Classic and Photoshop side by side, with only their own buttons", t.js("() => { const p = document.querySelector('#exportSettings .app-pair'); const [a, b] = [...p.children].map(x => x.getBoundingClientRect()); const lr = p.children[0]; return p.children.length === 2 && Math.abs(a.top - b.top) < 2 && b.left > a.right && !lr.textContent.includes('photos edited') && ![...lr.querySelectorAll('button')].some(x => x.textContent.includes('Revert')); }"))
    pick(3)
    check(t, "... the large preview shows what Photoshop saved", t.wait(lambda: near(t.js(pix, "#exportSettings .edit-preview > img"), (40, 90, 200)), 10), t.js(pix, "#exportSettings .edit-preview > img"))
    # Outro ⌘S: a foto é atualizada
    save_as_photoshop(copy3, (200, 60, 40))
    pick(3)
    check(t, "saving again in Photoshop updates the photo here", t.wait(lambda: (pick(3), near(t.js(pix, "#exportSettings .edit-preview > img"), (200, 60, 40)))[1], 14), t.js(pix, "#exportSettings .edit-preview > img"))
    before = len(opened())
    ps_button("Edit photo 03 again in Photoshop")
    t.wait(lambda: len(opened()) > before, 5)
    check(t, "Edit photo 03 again in Photoshop opens the same file", len(opened()) > before and opened()[-1].endswith(os.path.basename(copy3)) and len([f for f in os.listdir(edited_dir) if f.endswith('.tif')]) == 1, opened()[-1:])

    # Outra proporção salva pelo Photoshop (a foto foi cortada lá): recusada, como qualquer editada
    # (só com proporção na sessão; aqui As shot não confere nada)

    # A foto com acabamento do Photoshop fica fora do Lightroom (caminho A, 2026-11-12)
    lrbox = lambda: t.js("() => { const b = document.querySelector('#exportSettings .app-pair > .lr-block:not(.ps-block)'); const n = b.querySelector('.stay-note'); const st = b.querySelector('.lr-state'); return { buttons: [...b.querySelectorAll('.lr-actions button')].map(x => x.textContent.trim()), note: n ? n.textContent : '', state: st ? st.textContent.trim() : '' }; }")
    check(t, "a photo edited in Photoshop stays out of Lightroom: the box says so and the button loses 'again'", lrbox()["note"] == "Photo 03 stays out: edited in Photoshop." and lrbox()["buttons"] == ["Edit in Lightroom Classic"], lrbox())
    t.page.click("#exportSettings .export-strip > li:nth-child(3)", button="right")
    time.sleep(0.3)
    t.js("() => [...document.querySelectorAll('.app-menu button')].find(b => b.textContent.trim() === 'Edit just this photo in Lightroom Classic').click()")
    asked = t.wait(lambda: t.dialog_title().startswith("Photo 03 was edited in Photoshop"), 6)
    check(t, "... asking Lightroom for that photo explains and offers Revert to original, with a ? for the details", bool(asked) and t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent.trim())") == ["Cancel", "Revert to original"]
          and t.js("() => { const q = document.querySelector('#dialogTitle .info-tip'); return !!q && q.getAttribute('aria-label').includes('Stillpoint trash'); }"), t.dialog_title())
    t.dialog_click("Cancel")
    time.sleep(0.4)
    # Revert to original nessa janela reverte direto; na lixeira a editada aparece como do Photoshop
    t.page.click("#exportSettings .export-strip > li:nth-child(3)", button="right")
    time.sleep(0.3)
    t.js("() => [...document.querySelectorAll('.app-menu button')].find(b => b.textContent.trim() === 'Edit just this photo in Lightroom Classic').click()")
    t.wait(lambda: (t.dialog_title() or "").startswith("Photo 03 was edited in Photoshop"), 6)
    t.dialog_click("Revert to original")
    t.wait(lambda: marks()[2] == "", 10)
    base3 = os.path.splitext(files[2])[0]
    tr = t.js("async () => { const r = await window.trashList(); return (r.items || r.list || r).filter(x => x.editsOnly); }")
    check(t, "... Revert to original there reverts at once, and the trash knows the edit came from Photoshop", marks()[2] == "" and any(base3 in (x.get("psBases") or []) for x in tr), (marks(), [(x.get("bases"), x.get("psBases")) for x in tr]))
    t.undo()
    t.wait(lambda: marks()[2] == "PS", 10)
    check(t, "... undo brings the Photoshop edit back", marks()[2] == "PS", marks())
    t.dismiss()
    t.lr_block_button("Edit in Lightroom Classic")
    asked = t.wait(lambda: t.dialog_title() == "Photo 03 stays out of Lightroom Classic", 6)
    check(t, "... sending the session: a dialog says which photo stays out, the first time", bool(asked) and t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent.trim())") == ["Cancel", "Send 3 photos"], t.dialog_title())
    t.dialog_click("Send 3 photos")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Send as shot")
    t.wait(lambda: t.edit_tag(s), 15)
    t.dismiss_other()
    t.wait(lambda: "lr" in marks()[0], 8)
    check(t, "... the session goes without it: 3 photos in Lightroom Classic, photo 03 keeps PS and ED only", lrbox()["state"] == "In Lightroom Classic · 3 photos" and marks()[2] == "PS" and "lr" in marks()[1] and lrbox()["note"] == "Photo 03 stays out: edited in Photoshop."
          and len(t.lr.requests[-1]["photos"]) == 3 if hasattr(t.lr, "requests") and t.lr.requests else lrbox()["state"] == "In Lightroom Classic · 3 photos" and marks()[2] == "PS", (lrbox(), marks()))
    pick(1)
    ps_button("Edit photo 01 in Photoshop")
    asked = t.wait(lambda: t.dialog_title() == "Photo 01 is in Lightroom Classic", 6)
    check(t, "a photo that is in Lightroom Classic: Stillpoint asks first", bool(asked) and t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent.trim())") == ["Cancel", "Open in Photoshop anyway"], t.dialog_title())
    t.dialog_click("Cancel")
    time.sleep(0.5)
    copy1 = os.path.join(edited_dir, os.path.splitext(files[0])[0] + ".tif")
    check(t, "... Cancel opens nothing", not os.path.exists(copy1))
    ps_button("Edit photo 01 in Photoshop")
    t.wait(lambda: t.dialog_title() == "Photo 01 is in Lightroom Classic", 6)
    t.dialog_click("Open in Photoshop anyway")
    check(t, "... Open in Photoshop anyway makes the working copy", t.wait(lambda: os.path.exists(copy1), 10))
    # Salva no Photoshop: a foto sai do Lightroom
    time.sleep(1.2)
    save_as_photoshop(copy1, (90, 40, 160))
    # (40 s: em duas rodadas completas de 2026-12-20 a saída do Lightroom chegou depois dos 15 s; a captura da falha já
    # mostrava o estado certo)
    t.wait(lambda: marks()[0] == "PS" and lrbox()["state"] == "In Lightroom Classic · 2 photos", 40)
    check(t, "saving in Photoshop a photo that is in Lightroom: it leaves Lightroom (PS and ED, no LR; 2 photos there)", marks()[0] == "PS" and lrbox()["state"] == "In Lightroom Classic · 2 photos" and lrbox()["note"] == "Photos 01, 03 stay out: edited in Photoshop.", (marks(), lrbox()))
    t.dismiss()
    os.remove(copy1)
    t.wait(lambda: marks()[0] == "", 15)
    # Segundo envio da mesma sessão, com a mesma foto protegida: sem janela, só o aviso âmbar
    t.lr_block_button("Done editing")
    time.sleep(1.5)
    t.dismiss()
    t.lr_block_button("Edit in Lightroom Classic")
    if t.wait(lambda: t.dialog_title() == "Crop before Lightroom Classic?", 2):
        t.dialog_click("Send as shot")
    warned = t.wait(lambda: toast().startswith("3 photos sent to Lightroom Classic · Photo 03 stays out: edited in Photoshop") and toast(), 20)
    check(t, "... the second time: no dialog, an amber toast after sending", bool(warned) and t.dialog_title() != "Photo 03 stays out of Lightroom Classic" and t.js("() => document.querySelector('#toast').classList.contains('kind-warn')"), (toast(), t.dialog_title()))
    t.dismiss_other()
    # O Lightroom exporta por cima da foto 03: a editada deixa de ser a do Photoshop, o PS parado sai
    t.lr.set_edit(os.path.join(o, files[2]), (20, 200, 30))
    t.lr.export(o, t.project, s)
    t.wait(lambda: marks()[2].upper() == "LR", 15)
    pick(3)
    check(t, "a later Export to Stillpoint from Lightroom replaces the Photoshop edit: only ED stays", marks()[2].upper() == "LR" and block()["state"] == "", (marks(), block()))
    t.lr_block_button("Done editing")
    time.sleep(1.5)
    t.dismiss()
    # Editada do Lightroom aberta e salva no Photoshop: a miniatura mostra os dois programas, em verde (sem ED)
    check(t, "an edit from Lightroom shows a green LR on the thumbnail (no ED)", marks()[2] == "LR", marks())
    lr_file = [f for f in os.listdir(edited_dir) if f.startswith(os.path.splitext(files[2])[0] + ".")]
    pick(3)
    ps_button("Edit photo 03 in Photoshop")
    time.sleep(2.5)
    if lr_file:
        fp = os.path.join(edited_dir, lr_file[0])
        im = Image.open(fp); size = im.size; fmt = im.format; im.close()
        Image.new("RGB", size, (210, 40, 120)).save(fp, format=fmt)
    t.wait(lambda: marks()[2] == "LR+PS", 15)
    check(t, "... saved in Photoshop afterwards: green LR and green PS", marks()[2] == "LR+PS", (marks(), lr_file))
    t.dismiss()

    # Original RAW sem editada: não abre, explica e oferece o Lightroom
    raw = os.path.join(o, os.path.splitext(files[3])[0] + ".CR2")
    os.rename(os.path.join(o, files[3]), raw)
    t.close_export()
    time.sleep(1.0)
    t.export_edit(s)
    t.js("() => document.activeElement && document.activeElement.blur()")
    t.page.keyboard.press(" ")
    time.sleep(0.3)
    pick(4)
    ps_button("Edit photo 04 in Photoshop")
    asked = t.wait(lambda: t.dialog_title() == "Photo 04 is a RAW file", 6)
    check(t, "a RAW original with no edited version: the dialog explains and offers Lightroom Classic", bool(asked) and t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent.trim())") == ["Cancel", "Edit in Lightroom Classic"], t.dialog_title())
    t.dialog_click("Cancel")
    os.rename(raw, os.path.join(o, files[3]))
    t.close_export()

    # Sessão com proporção: a cópia vai recortada, e um arquivo salvo com outra forma é recusado
    s2 = t.shoot()
    t.dismiss()
    if not s2:
        check(t, "a second session for this scenario", False)
        return
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.5)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.4)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s2)
    time.sleep(0.4)
    t.js("() => [...document.querySelectorAll('#exportSettings .segmented button')].find(b => b.textContent === '1:1').click()")
    time.sleep(0.6)
    t.export_edit(s2)
    t.js("() => document.activeElement && document.activeElement.blur()")
    t.page.keyboard.press(" ")
    time.sleep(0.3)
    pick(1)
    o2 = t.originals(s2)
    files2 = sorted(f for f in os.listdir(o2) if not f.startswith(".") and f != "session.json")
    sq = os.path.join(t.project, "Edited", s2, os.path.splitext(files2[0])[0] + ".tif")
    ps_button("Edit photo 01 in Photoshop")
    t.wait(lambda: os.path.exists(sq), 10)
    info = tiff_info(sq) if os.path.exists(sq) else None
    check(t, "a 1:1 session: the working copy is already cut to the framing (square)", bool(info) and info[0] == info[1] and info[2] == 16, info)
    t.wait(lambda: marks()[0] == "ps", 8)
    t.close_export()
    t.page.click("#saveBtn")
    t.wait(lambda: t.export_open(), 5)
    time.sleep(0.6)
    t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
    time.sleep(0.5)
    t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s2)
    time.sleep(0.5)
    check(t, "... the framing is locked in step 1 while the photo is open in Photoshop", t.js("() => { const g = [...document.querySelectorAll('#exportSettings .segmented button')].filter(b => ['3:2','4:3','16:9','1:1','As shot'].includes(b.textContent)); return g.length > 0 && g.every(b => b.disabled); }"))
    t.export_edit(s2)
    t.js("() => document.activeElement && document.activeElement.blur()")
    t.page.keyboard.press(" ")
    time.sleep(0.3)
    pick(1)
    save_as_photoshop(sq, (30, 160, 90))
    t.wait(lambda: marks()[0] == "PS", 15)
    check(t, "... saved with the same shape: it is the edited photo", marks()[0] == "PS" and t.session(s2)["edited"] == 1, marks())
    save_as_photoshop(sq, (30, 160, 90), size=(300, 200))
    t.wait(lambda: t.session(s2)["edited"] == 0, 15)
    check(t, "... saved with another shape (cut in Photoshop): refused, as any edited file", t.session(s2)["edited"] == 0 and bool(next((p for p in t.session(s2)["photos"] if p.get("refused")), None)), [p.get("refused") for p in t.session(s2)["photos"]])
    # A recusada não tem como ser consertada se o Photoshop já fechou: Revert to original… também vale para ela
    t.wait(lambda: t.js("() => { const b = document.querySelector('#exportSettings .ed-strip'); return !!b && b.textContent.includes('1 not used') && [...b.querySelectorAll('button')].some(x => x.textContent.trim() === 'Revert to original…'); }"), 10)
    check(t, "... the Edited photos strip offers Revert to original… for the photo that was not used", t.lr_block_button("Revert to original…"))
    asked = t.wait(lambda: t.dialog_title() == "Revert 1 photo to the original?", 5)
    t.dialog_click("Revert to original")
    t.wait(lambda: not os.path.exists(sq), 8)
    time.sleep(1.5)
    check(t, "... it moves the refused file to the trash and the photo is as shot again", bool(asked) and not os.path.exists(sq) and not any(p.get("refused") for p in t.session(s2)["photos"]) and t.session(s2)["edited"] == 0, (t.dialog_title(), [p.get("refused") for p in t.session(s2)["photos"]]))
    t.undo()
    t.wait(lambda: os.path.exists(sq), 8)
    check(t, "... and undo brings the file back", os.path.exists(sq))
    os.remove(sq)
    time.sleep(3)
    t.dismiss()
    t.close_export()


def dismiss_delete(self):
    if self.js("() => !document.getElementById('dialogOverlay').classList.contains('hidden')"):
        self.js("() => { const b = [...document.querySelectorAll('#dialogActions button')].find(x => /^Delete/.test(x.textContent.trim())); b && b.click(); }")
        time.sleep(0.6)


T.dismiss_delete = dismiss_delete


def scenario_camera_tags(t, name, photos):
    line("\n== 22. Camera settings: many warning tags next to a camera name")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "6"
    t.env["STILLPOINT_FAKE_TAGS"] = "1"
    try:
        t.restart_app()
        t.dismiss()
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(1.5)
        rows = t.js("() => [...document.querySelectorAll('#csBody td.name')].filter(td => /^0[1-6] /.test(td.textContent)).map(td => [td.querySelectorAll('.cs-focus-tag.warn').length, (td.querySelector('.cs-tag-more') || { dataset: {} }).dataset.count || '', !!td.querySelector('.cs-tag-more svg')])")
        # 01: nenhum aviso; 02: always 16:9 + 1; 03: 2; 04: 3; 05: 4; 06: 5
        check(t, "tags: no warning tags next to the name; a camera with warnings shows one alert (the triangle), with 1 or many",
              rows == [[0, "", False], [0, "2", True], [0, "2", True], [0, "3", True], [0, "4", True], [0, "5", True]], rows)
        # Com o MF junto (como nas câmeras de verdade), nada é cortado: o contador fica inteiro dentro da célula
        t.js("() => document.querySelectorAll('#csBody td.name').forEach(td => { if (!/^0[1-6] /.test(td.textContent) || td.querySelector('.cs-focus-tag:not(.warn)')) return; const m = document.createElement('span'); m.className = 'cs-focus-tag'; m.textContent = 'MF'; td.insertBefore(m, td.querySelector('.cs-focus-tag, small')); })")
        time.sleep(0.3)
        check(t, "tags: with the MF tag too, the alert is whole inside the name cell (nothing cut with '…')",
              t.js("() => [...document.querySelectorAll('#csBody td.name .cs-tag-more')].every(m => { const r = m.getBoundingClientRect(), c = m.closest('td').getBoundingClientRect(); return r.width > 8 && r.right <= c.right + 0.5 && getComputedStyle(m.closest('td')).overflow === 'visible'; })"))
        t.shot("camera-tags-mf")
        t.page.hover("#csBody tr:nth-of-type(6) td.name .cs-tag-more")
        time.sleep(0.4)
        pop = t.js("() => { const p = document.querySelector('.cs-tag-pop'); return p ? [p.querySelector('b').textContent, p.querySelectorAll('.cs-tag-pop-row').length, p.getBoundingClientRect().bottom <= window.innerHeight] : null; }")
        check(t, "tags: the mouse over the alert opens the whole list, inside the window", bool(pop) and pop[1] >= 3 and pop[0] == "%d warnings" % pop[1] and pop[2], pop)
        t.shot("camera-tags")
        t.page.mouse.move(5, 5)
        time.sleep(0.3)
        check(t, "tags: the list closes when the mouse leaves", t.js("() => !document.querySelector('.cs-tag-pop')"))
        t.js("() => document.querySelector('#csBody .cs-tag-more').click()")
        time.sleep(0.2)
        opened = t.js("() => !!document.querySelector('.cs-tag-pop')")
        t.button("Done")
        time.sleep(0.3)
        check(t, "tags: a click opens the list too, and closing Camera settings closes it", opened and t.js("() => !document.querySelector('.cs-tag-pop')"))
    finally:
        del t.env["STILLPOINT_FAKE_TAGS"]
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.restart_app()


def _mark_centers(path):
    """Os centros das bolas vermelha, verde e azul numa foto da cena da haste (frações da foto)."""
    im = Image.open(path).convert("RGB")
    w, h = im.size
    small = im.resize((w // 4, h // 4))
    sums = {k: [0, 0, 0] for k in ("r", "g", "b")}
    for i, (r, g, b) in enumerate(small.getdata()):
        x, y = i % small.width, i // small.width
        k = "r" if r > 150 and g < 90 and b < 90 else "g" if g > 120 and r < 90 and b < 110 else "b" if b > 150 and r < 90 and g < 120 else None
        if k:
            sums[k][0] += x; sums[k][1] += y; sums[k][2] += 1
    return [((sums[k][0] / sums[k][2] + 0.5) / small.width, (sums[k][1] / sums[k][2] + 0.5) / small.height) if sums[k][2] else None for k in ("r", "g", "b")]


def scenario_align_scene(t, name, photos):
    line("\n== Align cameras with no marks: a person or object of the scene (P2 and M2, chosen by the owner on 2026-12-24)")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_FOCAL"] = "35"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.dismiss()
        align_open(t)
        row = lambda: t.js("""() => { const o = document.getElementById('alModeOverlay'); const rows = [...o.querySelectorAll('.al-mode-card[data-mode=auto] .al-mode-row')];
            return { labs: rows.map((r) => r.querySelector('.al-mode-lab').textContent + (getComputedStyle(r).display === 'none' ? '-' : '')),
              ref: [...o.querySelectorAll('.al-ref-seg button')].map((b) => b.textContent + (b.classList.contains('on') ? '*' : '')),
              say: o.querySelector('.al-mode-say').textContent, bands: getComputedStyle(o.querySelector('.al-mode-bands')).visibility }; }""")
        r0 = row()
        check(t, "scene: the choice window has a Reference row above Your marks: Marks on a stick (chosen) and Person or object",
              r0["labs"] == ["Reference", "Your marks"] and r0["ref"] == ["Marks on a stick*", "Person or object"] and r0["bands"] == "visible", r0)
        t.js("() => document.querySelector('.al-ref-seg button[data-reference=scene]').click()"); time.sleep(0.4)
        r1 = row()
        check(t, "scene: with Person or object, Your marks and the printed bands go away and the line says what changes",
              r1["labs"] == ["Reference", "Your marks-"] and r1["ref"] == ["Marks on a stick", "Person or object*"] and r1["bands"] == "hidden" and r1["say"].startswith("From a person or an object in the scene"), r1)
        t.shot("scene-choice")
        t.button("Fire")
        check(t, "scene: Fire opens Mark and aim, asking for three points",
              t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4 && (document.querySelector('#csAlignMain .al-title') || {}).textContent === 'Click three points'"), 40))
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        time.sleep(0.5)
        ords = t.js("() => [...document.querySelectorAll('#csAlignOrder .al-ord')].map(e => e.textContent)")
        check(t, "scene: the three clicks are Point 1, Point 2, Point 3", ords == ["1Point 1", "2Point 2", "3Point 3"], ords)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        files = {c: [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + c + "_IMG_" in x][0] for c in t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(e => e.dataset.camera)")}
        cams = list(files.keys())
        real = {c: _mark_centers(os.path.join(order_dir, sess, files[c])) for c in cams}
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for k in range(3):
            t.page.mouse.click(box["x"] + real[cams[0]][k][0] * box["width"], box["y"] + real[cams[0]][k][1] * box["height"]); time.sleep(0.25)
        check(t, "scene: after the three clicks the app looks for the points in the other photos and selects the first camera to check",
              t.wait(lambda: t.js("() => !!document.getElementById('csAlignPointsRight')"), 60))
        st = t.js("""() => ({ list: [...document.querySelectorAll('#csAlignMain .ma-item')].map(e => (e.classList.contains('sel') ? '*' : '') + (e.querySelector('.t') ? e.querySelector('.t').textContent + (e.querySelector('.t.al-sug-t') ? '!' : '') : '')),
            title: document.querySelector('#csAlignMain .ma-side .al-title').textContent, ords: [...document.querySelectorAll('#csAlignOrder .al-ord')].map(e => e.textContent + (e.classList.contains('sug') ? '!' : '')),
            dots: [...document.querySelectorAll('#csAlignMain .ma-row .al-dot.sug')].map(e => e.dataset.n).join(''), yours: (document.querySelector('#csAlignMain .al-yours .al-title') || {}).textContent,
            yourDots: document.querySelectorAll('#csAlignMain .al-yours .al-your-dot').length, yourImg: (document.querySelector('#csAlignMain .al-yours-photo') || { style: {} }).style.backgroundImage.length > 10,
            foot: document.getElementById('csAlignNote').textContent, review: [...document.querySelectorAll('#csAlign .btn-primary, #csAlignFoot .btn-primary')].filter(b => b.textContent === 'Review alignment').map(b => b.disabled) })""")
        check(t, "scene (M2): the clicked camera says 'Marked by you', the others 'Suggested · check the points' in amber; the first one to check is selected, with three amber suggested points, 'Check the three points', and 'Your clicks · camera 01' beside it",
              st["list"] == ["Marked by you", "*Suggested · check the points!", "Suggested · check the points!", "Suggested · check the points!"] and st["title"] == "Check the three points"
              and st["ords"] == ["1Point 1 · suggested!", "2Point 2 · suggested!", "3Point 3 · suggested!"] and st["dots"] == "123" and st["yours"] == "Your clicks · camera 01" and st["yourDots"] == 3 and st["yourImg"]
              and st["foot"].startswith("3 of 4 cameras to check") and st["review"] == [True], st)
        t.shot("scene-check")
        # A procura: os pontos sugeridos caem perto das bolas de verdade (cena simples; numa pessoa erra mais)
        sug = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-row .al-dot.sug')].map(e => [parseFloat(e.style.left) / 100, parseFloat(e.style.top) / 100])")
        err = max(max(abs(sug[k][0] - real[cams[1]][k][0]), abs(sug[k][1] - real[cams[1]][k][1])) for k in range(3))
        check(t, "scene: in the pole scene the suggested points of camera 02 land near the real ones (within 3% of the photo)", err < 0.03, (err, sug, real[cams[1]]))
        # Arrastar um ponto: vira "placed by you"
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        x0, y0 = box["x"] + sug[0][0] * box["width"], box["y"] + sug[0][1] * box["height"]
        t.page.mouse.move(x0, y0); t.page.mouse.down(); t.page.mouse.move(x0 + 14, y0 + 6, steps=4); t.page.mouse.up(); time.sleep(0.6)
        o2 = t.js("() => [...document.querySelectorAll('#csAlignOrder .al-ord')].map(e => e.textContent)")
        check(t, "scene: dragging a suggested point marks it as placed by you", o2 and o2[0] == "1Point 1 · placed by you" and o2[1] == "2Point 2 · suggested", o2)
        # Points are right · next numa câmera; Approve all aceita as que faltam de uma vez
        seen = []
        for _ in range(1):
            seen.append(t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera"))
            t.js("() => document.getElementById('csAlignPointsRight').click()"); time.sleep(0.6)
        left2 = t.js("() => document.querySelectorAll('#csAlignMain .ma-item .t.al-sug-t').length")
        t.js("() => document.getElementById('csAlignApproveAll').click()"); time.sleep(0.6)
        end = t.js("""() => ({ btn: !!document.getElementById('csAlignPointsRight'), list: [...document.querySelectorAll('#csAlignMain .ma-item .t.al-sug-t')].length,
            review: [...document.querySelectorAll('button')].filter(b => b.textContent === 'Review alignment').map(b => b.disabled), foot: document.getElementById('csAlignNote').textContent })""")
        check(t, "scene: 'Points are right · next' goes to the next camera; 'Approve all' accepts the rest at once, and Review alignment lights up",
              seen == cams[1:2] and left2 == 2 and not end["btn"] and end["list"] == 0 and t.wait(lambda: t.js("() => [...document.querySelectorAll('button')].filter(b => b.textContent === 'Review alignment').map(b => b.disabled)") == [False], 8) and "to check" not in end["foot"], (seen, end))
        t.button("Review alignment")
        check(t, "scene: Review alignment opens the last step with the photos lined up", t.wait(lambda: t.js("() => document.querySelector('#csAlignStep2').classList.contains('on')"), 20))
        t.shot("scene-review")
        t.button("Cancel"); time.sleep(0.4)
        t.dismiss()
    finally:
        del t.env["STILLPOINT_FAKE_FOCAL"]
        del t.env["STILLPOINT_FAKE_PHOTOS"]


def scenario_align_cameras(t, name, photos):
    line("\n== 21. Align cameras in the Test shot (the pole scene)")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_FOCAL"] = "35"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_TEST_SAVE_FOLDER"] = os.path.join(t.tmp, "bands-out")
    os.makedirs(t.env["STILLPOINT_TEST_SAVE_FOLDER"], exist_ok=True)
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(1.0)
        t.js("() => document.getElementById('csTest').click()")
        check(t, "align: the Test shot shows the photos", t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30))
        check(t, "align: the Test shot no longer has an 'Align cameras' button (the way in is the main window)",
              t.js("() => [...document.querySelectorAll('#csGallery .gallery-actions button')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.textContent.trim()).join('|')") == "Hide photos")
        align_open(t)
        ch = t.js("""() => { const o = document.getElementById('alModeOverlay'), d = o.querySelector('.al-mode-dialog');
            const cards = [...o.querySelectorAll('.al-mode-card')], r = cards.map((c) => c.getBoundingClientRect());
            return { shown: !o.classList.contains('hidden'), title: d.querySelector('h3').textContent, cards: cards.map((c) => c.dataset.mode + (c.classList.contains('on') ? '*' : '') + ':' + c.querySelector('b').textContent),
              sameH: Math.abs(r[0].height - r[1].height) <= 1, tips: cards.map((c) => !!c.querySelector('.info-tip.al-mode-tip')), round: getComputedStyle(o.querySelector('.info-tip')).borderRadius,
              marks: [...o.querySelectorAll('.al-mode-card[data-mode=auto] .al-mode-seg:not(.al-ref-seg) button')].map((b) => b.dataset.marks + (b.classList.contains('on') ? '*' : '') + ':' + b.textContent), say: o.querySelector('.al-mode-say').textContent,
              bands: !!o.querySelector('.al-mode-card[data-mode=auto] .al-mode-bands #csAlignBands'), manualOpts: o.querySelectorAll('.al-mode-card[data-mode=manual] button').length, svgs: o.querySelectorAll('.al-mode-seg svg').length,
              win: !document.getElementById('camSettingsOverlay').classList.contains('hidden'), noP: !o.querySelector('.al-mode-dialog > p') }; }""")
        check(t, "align: it starts with the window that chooses Automatic or Manual (two boxes of the same height, a round ? in each, no sentence under the title); Automatic holds Your marks (a two-way switch, no drawings) and Save bands (PDF); Manual has no options; the Align cameras window is not open yet",
              ch["shown"] and ch["title"] == "Align cameras" and ch["cards"] == ["auto*:Automatic", "manual:Manual"] and ch["sameH"] and ch["tips"] == [True, True] and ch["round"] == "50%" and ch["marks"] == ["even*:Equal distances", "uneven:Not equal"]
              and ch["say"].startswith("The complete alignment") and ch["bands"] and ch["manualOpts"] == 0 and ch["svgs"] == 0 and not ch["win"] and ch["noP"], ch)
        t.shot("align-prepare")
        # Printed bands: o app grava a folha das faixas em PDF na pasta escolhida
        save_dir = t.env.get("STILLPOINT_TEST_SAVE_FOLDER") or ""
        t.js("() => document.getElementById('csAlignBands').click()")
        pdf = os.path.join(save_dir, "Stillpoint bands.pdf")
        ok = bool(save_dir) and t.wait(lambda: os.path.exists(pdf), 5)
        head = open(pdf, "rb").read() if ok else b""
        check(t, "align: 'Save bands (PDF)' saves 'Stillpoint bands.pdf' (a PDF with the three orange bands)",
              ok and head.startswith(b"%PDF-1.4") and head.count(b"1 0.416 0 rg") == 6 and b"edge to edge" in head and b"centers of the bands" not in head and head.rstrip().endswith(b"%%EOF"), (save_dir, len(head)))
        check(t, "align: the choice window offers Cancel and Fire",
              t.js("() => [...document.querySelectorAll('.al-mode-actions button')].map(b => b.textContent).join('|')") == "Cancel|Fire")
        before = sorted(os.listdir(os.path.join(t.data, "Order photos")))
        t.button("Fire")
        check(t, "align: Fire takes the photos and opens the Align cameras window on Mark and aim (the choice window goes away; Camera settings itself stays hidden behind it)",
              t.wait(lambda: t.js("() => document.querySelector('#csAlignStep1').classList.contains('on') && document.querySelectorAll('#csAlignMain .ma-item').length === 4 && document.getElementById('alModeOverlay').classList.contains('hidden') && !document.getElementById('csAlign').classList.contains('hidden')"), 40)
              and t.js("() => getComputedStyle(document.getElementById('csBody')).display === 'none' && getComputedStyle(document.querySelector('.cs-head')).display === 'none'"))
        t.button("← Back"); time.sleep(0.6)
        check(t, "align: ← Back from Mark and aim returns to the choice window", t.js("() => !document.getElementById('alModeOverlay').classList.contains('hidden') && document.getElementById('camSettingsOverlay').classList.contains('hidden')"))
        t.button("Fire again")
        check(t, "align: with no Prepare screen the automatic way has two steps, in the app standard (M1): '1 Mark and aim', '2'",
              t.wait(lambda: t.js("() => [1, 2, 3].map((k) => { const e = document.getElementById('csAlignStep' + k); return e.classList.contains('hidden') ? '-' : e.textContent; })") == ["1 Mark and aim", "2", "-"], 40))
        check(t, "align: after Fire, step 2 Mark and aim with one row per camera",
              t.wait(lambda: t.js("() => document.querySelector('#csAlignStep1').classList.contains('on') && document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 30))
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        time.sleep(0.5)
        # Janela estreita (item 5 da lista do dono): a coluna da direita (os pontos) não pode ficar cortada
        vp2 = t.page.viewport_size
        fit2 = {}
        for w, h in ((1100, 760), (960, 680)):
            t.page.set_viewport_size({"width": w, "height": h}); time.sleep(0.8)
            fit2[w] = t.js("() => { const m = document.getElementById('csAlignMain'), s = m.querySelector('.ma-side').getBoundingClientRect(), box = m.getBoundingClientRect(), ph = m.querySelector('.ma-row > .al-photo').getBoundingClientRect(); return [m.scrollWidth <= m.clientWidth + 1, s.right <= box.right + 1 && s.width >= 200, Math.round(ph.width) >= 200]; }")
        t.shot("align-step2-narrow")
        t.page.set_viewport_size(vp2); time.sleep(0.8)
        check(t, "align, step 2, narrow window (down to the smallest the window allows): the column on the right is whole, the big photo gets smaller instead",
              all(all(v) for v in fit2.values()), fit2)
        t.shot("align-step2-before")
        # Os cliques na foto da câmera escolhida (a 01), a uns pixels do centro de cada bola
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        centers = _mark_centers(os.path.join(order_dir, sess, f))
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        click = lambda k: (t.page.mouse.click(box["x"] + centers[k][0] * box["width"] + 12, box["y"] + centers[k][1] * box["height"] - 9), time.sleep(0.25))
        order = lambda: t.js("() => [...document.querySelectorAll('#csAlignOrder .al-ord')].map(e => e.classList.contains('done') ? 'done' : e.classList.contains('on') ? 'on' : '-').join(' ')")
        check(t, "align: the order of the clicks is shown (Top mark is the one to click), with the link cursor over the photo",
              order() == "on - -" and t.js("() => getComputedStyle(document.querySelector('#csAlignMain .ma-row > .al-photo')).cursor") == "pointer", order())
        check(t, "align: the marking instructions are to the right of the big photo",
              t.js("() => document.getElementById('csAlignOrder').getBoundingClientRect().left >= document.querySelector('#csAlignMain .ma-row > .al-photo').getBoundingClientRect().right"))
        # Zoom: a roda aproxima em volta do mouse; o clique continua caindo no lugar certo da foto
        cx0, cy0 = box["x"] + centers[0][0] * box["width"], box["y"] + centers[0][1] * box["height"]
        t.page.mouse.move(cx0, cy0)
        for _ in range(6):
            t.page.mouse.wheel(0, -100)
            time.sleep(0.05)
        time.sleep(0.4)
        t.shot("align-zoom")
        z = t.js("() => document.querySelector('#csAlignMain .al-ztag').textContent")
        check(t, "align: scrolling over the big photo zooms in around the mouse (the tag shows the zoom)", z.startswith("zoom ") and int(z[5:-1]) > 150, z)
        t.page.mouse.click(cx0 + 20, cy0 - 14)   # 20 px na tela, com zoom, é menos que isso na foto
        time.sleep(0.3)
        dot = t.js("() => { const d = document.querySelector('#csAlignMain .al-dot.num'); return [parseFloat(d.style.left) / 100, parseFloat(d.style.top) / 100]; }")
        zf = int(z[5:-1]) / 100
        check(t, "align: a click with zoom lands on the right place of the photo",
              abs(dot[0] - (centers[0][0] + 20 / zf / box["width"])) < 0.004 and abs(dot[1] - (centers[0][1] - 14 / zf / box["height"])) < 0.004, dot)
        # Espaço + arrastar: a mão aberta sobre a foto; arrastando, a mão fechada vale até fora da foto
        t.page.keyboard.down("Space")
        t.page.mouse.move(cx0, cy0 + 60)
        grab = t.js("() => getComputedStyle(document.querySelector('#csAlignMain .ma-row > .al-photo')).cursor")
        tr0 = t.js("() => document.querySelector('#csAlignMain .al-zoom').style.transform")
        t.page.mouse.down()
        t.page.mouse.move(box["x"] - 80, box["y"] + box["height"] + 60, steps=4)
        grabbing = t.js("() => { const e = document.elementFromPoint(%d, %d); return e ? getComputedStyle(e).cursor : ''; }" % (box["x"] - 80, box["y"] + box["height"] + 60))
        tr1 = t.js("() => document.querySelector('#csAlignMain .al-zoom').style.transform")
        t.page.mouse.up()
        t.page.keyboard.up("Space")
        time.sleep(0.2)
        check(t, "align: holding space shows the open hand over the photo; while dragging, the closed hand stays even outside the photo, and the photo moves",
              grab == "grab" and grabbing == "grabbing" and tr0 != tr1 and not t.js("() => !!document.querySelector('.al-shield')"), (grab, grabbing))
        # Com zoom, arrastar direto (sem espaço) desloca e não marca; clique duplo volta à foto inteira e não marca
        marks0 = t.js("() => document.querySelectorAll('#csAlignMain .al-dot.num').length")
        t.page.mouse.move(cx0, cy0 + 60)
        t.page.mouse.down()
        t.page.mouse.move(cx0 + 50, cy0 + 100, steps=4)
        t.page.mouse.up()
        time.sleep(0.2)
        tr2 = t.js("() => document.querySelector('#csAlignMain .al-zoom').style.transform")
        check(t, "align: with zoom, dragging moves the photo without the space key and does not mark",
              tr2 != tr1 and t.js("() => document.querySelectorAll('#csAlignMain .al-dot.num').length") == marks0, (tr1, tr2))
        t.page.mouse.dblclick(cx0, cy0 + 60)
        time.sleep(0.5)
        check(t, "align: a double-click shows the whole photo again and does not mark",
              t.js("() => document.querySelector('#csAlignMain .al-ztag').classList.contains('hidden')") and t.js("() => document.querySelectorAll('#csAlignMain .al-dot.num').length") == marks0)
        t.js("() => [...document.querySelectorAll('#csAlignMain .al-zbtns button')].find(b => b.textContent === '+').click()")
        zplus = t.js("() => document.querySelector('#csAlignMain .al-ztag').textContent")
        t.js("() => [...document.querySelectorAll('#csAlignMain .al-zbtns button')].find(b => b.textContent === 'Fit').click()")
        check(t, "align: the + button zooms in (150%) and Fit shows the whole photo, without marking",
              zplus == "zoom 150%" and t.js("() => document.querySelector('#csAlignMain .al-ztag').classList.contains('hidden')") and t.js("() => document.querySelectorAll('#csAlignMain .al-dot.num').length") == marks0, zplus)
        for _ in range(6):
            t.page.mouse.wheel(0, -100)
            time.sleep(0.05)
        t.page.keyboard.press("Control+z")
        t.page.mouse.move(cx0, cy0 + 60)
        for _ in range(12):
            t.page.mouse.wheel(0, 100)
            time.sleep(0.05)
        time.sleep(0.4)
        check(t, "align: scrolling back returns to the whole photo", t.js("() => document.querySelector('#csAlignMain .al-ztag').classList.contains('hidden')"))
        click(0)
        click(1)
        check(t, "align: after two clicks, Top and Middle are ticked, Bottom is next, and the clicks are numbered on the photo",
              order() == "done done on" and t.js("() => [...document.querySelectorAll('#csAlignMain .ma-view2 .al-dot.num')].map(e => e.textContent).join('')") == "12", order())
        t.shot("align-clicking")
        t.page.keyboard.press("Control+z")
        time.sleep(0.3)
        check(t, "align: Ctrl+Z takes back the last click", order() == "done on -", order())
        click(1)
        click(2)
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4"), 60)
        # Lista estreita (layout C): o estado numa faixa na base da miniatura, no lugar da etiqueta embaixo do nome
        vp3 = t.page.viewport_size
        wide = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => [getComputedStyle(i.querySelector('.ma-strip')).display, getComputedStyle(i.querySelector('.cs-tag')).display, i.querySelector('.cs-tag').textContent])")
        t.page.set_viewport_size({"width": 1100, "height": 760}); time.sleep(0.8)
        # ↑ ↓ andam entre as câmeras mesmo sem o foco na lista (dono, 2026-12-11)
        selcam = lambda: t.js("() => { const all = [...document.querySelectorAll('#csAlignMain .ma-list .ma-item:not(.gone)')]; return all.findIndex((x) => x.classList.contains('sel')); }")
        t.js("() => { if (document.activeElement) document.activeElement.blur(); }"); k0 = selcam()
        t.page.keyboard.press('ArrowDown'); time.sleep(0.5); k1 = selcam()
        t.page.keyboard.press('ArrowUp'); time.sleep(0.5); k2 = selcam()
        check(t, 'align, step 2: the up and down arrows go from camera to camera also when the focus is not on the list', k0 >= 0 and k1 == k0 + 1 and k2 == k0, (k0, k1, k2))
        narrow = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => { const s = i.querySelector('.ma-strip'), p = i.querySelector('.al-photo').getBoundingClientRect(), r = s.getBoundingClientRect(); return [getComputedStyle(s).display, getComputedStyle(i.querySelector('.cs-tag')).display, s.textContent, Math.abs(r.bottom - p.bottom) < 2 && r.left >= p.left - 1 && r.right <= p.right + 1]; })")
        t.shot("align-step2-narrow-states")
        t.page.set_viewport_size(vp3); time.sleep(0.8)
        short = lambda tag: "Ready" if tag == "Ready" else tag.replace(" needed", "")
        check(t, "align, step 2, narrow window: each camera shows its state in a strip at the foot of its thumbnail ('Ready', '2 fixes'), in place of the tag under the name; wide, the tag is back",
              len(narrow) == 4 and all(n[0] == "flex" and n[1] == "none" and n[3] for n in narrow) and all(w[0] == "none" and w[1] != "none" for w in wide)
              and [n[2] for n in narrow] == [short(w[2]) for w in wide], (wide, narrow))
        t.page.keyboard.press("Control+z")
        time.sleep(0.5)
        check(t, "align: Ctrl+Z right after the third click undoes the marking (two clicks back on the photo, no camera marked)",
              order() == "done done on" and t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length") == 0, order())
        click(2)
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && ![...document.querySelectorAll('#csAlignMain .cs-tag')].some(e => e.textContent === 'Marks not found') && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        check(t, "align: after three clicks, the app finds the marks in every photo and gives each camera its instructions", ok,
              t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => i.textContent).join(' | ')"))
        t.shot("align-step2-after")
        lines = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-under .in-list li')].map(l => l.className + ':' + l.textContent)")
        check(t, "align: the chosen camera shows what to change (aim, level, size)", any(l.startswith("fix:Turn") or l.startswith("ok:Aim") for l in lines)
              and any("Level" in l for l in lines) and any("Size" in l or "Sees it" in l for l in lines), lines)
        # Os cliques foram levados ao centro: o ponto do meio fica perto do centro da bola verde
        mid = t.js("() => { const d = [...document.querySelectorAll('#csAlignMain .ma-row > .al-photo .al-dot')][1]; return d ? [parseFloat(d.style.left) / 100, parseFloat(d.style.top) / 100] : null; }")
        err = abs(mid[0] - centers[1][0]) * 1800 + abs(mid[1] - centers[1][1]) * 1200 if mid else 999
        check(t, "align: the clicks go to the center of the marks (within 4 px)", err < 4, err)
        t.button("Review alignment")
        t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage') && !document.querySelector('#csAlignMain .align-wait') && /Keeps/.test(document.getElementById('alignKeeps').textContent)"), 15)
        s3 = lambda: t.js("() => { const f = [...document.querySelectorAll('#csAlignMain .align-num')].map((i) => i.value); return { on: document.getElementById('csAlignStep2').classList.contains('on'), thumbs: document.querySelectorAll('#csAlignMain .export-strip li.frame:not(.gone)').length, where: (document.querySelector('#csAlignMain .align-where') || {}).textContent || '', fields: f, tools: !!document.getElementById('alignTools'), flip: !!document.querySelector('#csAlignMain .flip-row'), ratio: /Aspect ratio/.test(document.getElementById('csAlignMain').textContent), note: document.getElementById('csAlignNote').textContent + '|' + document.getElementById('csAlignNote').dataset.hand, back: document.getElementById('alignBackStick').disabled, play: (document.getElementById('alignPlay') || {}).title || '', bar: (() => { const b = document.getElementById('alignPlayBar'), s = document.querySelector('#csAlignMain .align-stage').getBoundingClientRect(), r = b.getBoundingClientRect(); return [b.parentNode.classList.contains('align-stage'), Math.round(s.right - r.right), Math.round(r.top - s.top), b.textContent.includes('Speed') && b.textContent.includes('Reverse loop')]; })(), topRow: document.querySelector('#csAlignMain .rig-top').textContent, sub: document.getElementById('csAlignSub').textContent }; }")
        # (a barra de tocar fica escondida em cima e aparece com o mouse perto da borda de cima da foto grande)
        sb0 = t.page.locator("#csAlignMain .align-stage").bounding_box()
        t.page.mouse.move(sb0["x"] + sb0["width"] / 2, sb0["y"] + sb0["height"] / 2); time.sleep(0.8)
        hid = t.js("() => { const b = document.getElementById('alignPlayBar'), s = document.querySelector('#csAlignMain .align-stage').getBoundingClientRect(), r = b.getBoundingClientRect(); return [getComputedStyle(b).opacity, Math.round(s.top - r.top), Math.round(r.height / 2), Math.round(r.bottom - s.top)]; }")
        check(t, "align, step 3: away from it, the play bar sits dim in its place at the top right of the big photo (no grip)", hid[0] == "0.3" and -14 <= hid[1] <= 0 and not t.js("() => !!document.querySelector('.align-play-grip, .align-tools-grip')"), hid)
        t.page.mouse.move(sb0["x"] + sb0["width"] / 2, sb0["y"] + 6); time.sleep(0.5)
        d3 = s3()
        check(t, "align, step 3: with the mouse over it the play bar lights up", t.js("() => getComputedStyle(document.getElementById('alignPlayBar')).opacity") == "1" and t.js("() => document.querySelector('#csAlignMain .align-stage').classList.contains('play-near')"))
        check(t, "align: step 3 is the Align photos editor on the four photos (big photo, tools, Move/Size/Rotate, thumbnails), opening with the values from the stick",
              d3["on"] and d3["thumbs"] == 4 and d3["where"].startswith("Camera 01 of 04") and len(d3["fields"]) == 4 and d3["tools"] and "Adjust any photo by hand and play the sequence" in d3["sub"], d3)
        check(t, "align: step 3 has Flip (kept with the alignment of each camera), the Aspect ratio of the new sessions, 'Play the sequence' and 'Back to the stick values' (off: nothing adjusted)",
              d3["flip"] and d3["ratio"] and d3["play"].startswith("Play the sequence") and d3["back"] and d3["note"] == "|0", d3)
        check(t, "align: step 3 has the play controls over the big photo, at the top right (‹ ▶ › Speed, Reverse loop), and the top row keeps only the camera, Keeps and Back to the stick values",
              d3["bar"][0] and 0 <= d3["bar"][1] <= 14 and 0 <= d3["bar"][2] <= 14 and d3["bar"][3] and "Play" not in d3["topRow"] and "Speed" not in d3["topRow"] and "Back to the stick values" in d3["topRow"], (d3["bar"], d3["topRow"]))
        keeps = t.js("() => { const e = document.getElementById('alignKeeps'); return e ? [e.className, e.textContent] : null; }")
        check(t, "align: step 3 says how much of each photo the alignment keeps (amber below 80%)",
              bool(keeps) and keeps[1].startswith("Keeps ") and keeps[1].endswith("% of each photo") and ("warn" in keeps[0]) == (int(keeps[1].split("Keeps ")[1].split("%")[0]) < 80), keeps)
        # Move, além do limite: a foto (girada) desliza encostada na borda acompanhando o mouse, sem travar num canto
        # e sem saltar; ao voltar para dentro, segue o mouse de novo (gravação do dono, 2026-11-26)
        t.page.keyboard.press("m"); time.sleep(0.2)
        sbm = t.page.locator("#csAlignMain .align-stage").bounding_box()
        mx0, my0 = sbm["x"] + sbm["width"] / 2 - 70, sbm["y"] + sbm["height"] / 2 - 50  # (fora do losango da âncora, que fica na marca do meio)
        pos = lambda: [float(x) for x in s3()["fields"][:2]]
        p0 = pos(); rot0 = float(s3()["fields"][3])
        t.page.mouse.move(mx0, my0); t.page.mouse.down(); t.page.mouse.move(mx0 + 60, my0 + 2); time.sleep(0.15)
        track = []
        for dy in (0, 12, 24, 36, 48):
            t.page.mouse.move(mx0 + 700, my0 + dy); time.sleep(0.15); track.append(pos())
        t.page.mouse.move(mx0 + 700, my0 + 400); time.sleep(0.15); corner = pos()
        t.page.mouse.move(mx0 + 700, my0 + 398); time.sleep(0.15); corner2 = pos()
        # Voltando o mouse só um pouco, a foto já volta junto (não é preciso refazer o caminho até o ponto de partida)
        t.page.mouse.move(mx0 + 700 - 30, my0 + 398 - 20); time.sleep(0.15); back1 = pos()
        t.page.mouse.move(mx0 + 700 - 60, my0 + 398 - 40); time.sleep(0.15); back2 = pos()
        t.page.mouse.up(); time.sleep(0.4)
        steps = [round(track[i + 1][1] - track[i][1], 1) for i in range(4)]
        check(t, "align, Move past the limit: the rotated photo slides along the edge following the mouse (even steps, no sticking)",
              abs(rot0) > 0.2 and all(x > 0 for x in steps) and max(steps) - min(steps) <= 2 and abs(track[-1][0] - track[0][0]) <= 6, (rot0, p0, track, steps))
        check(t, "align, Move past the limit: it does not jump at the corner, and coming back the photo moves back at once, with the mouse (no need to go all the way back)",
              abs(corner[0] - corner2[0]) <= 8 and abs(corner[1] - corner2[1]) <= 8 and back1[0] < corner2[0] - 5 and back1[1] < corner2[1] - 3 and back2[0] < back1[0] - 5 and back2[1] < back1[1] - 3, (p0, corner, corner2, back1, back2))
        t.page.keyboard.press("a"); time.sleep(0.2)
        t.js("() => { const b = document.getElementById('alignBackStick'); if (b && !b.disabled) b.click(); }"); time.sleep(0.5)
        # Cancel com trabalho feito pergunta antes: "Keep aligning" fica; (o "Leave without saving" é conferido adiante)
        t.js("() => [...document.querySelectorAll('#csAlignFoot button')].find((b) => b.textContent.trim() === 'Cancel').click()"); time.sleep(0.5)
        ask = t.js("() => { const o = document.getElementById('dialogOverlay'); return [!o.classList.contains('hidden'), o.textContent.includes('Leave without saving?'), [...o.querySelectorAll('button')].map((b) => b.textContent.trim() + (b.classList.contains('btn-primary') ? '*' : ''))]; }")
        check(t, "align: Cancel with marks and adjustments made asks before leaving ('Keep aligning' in green / 'Leave without saving')", ask[0] and ask[1] and ask[2] == ["Keep aligning*", "Leave without saving"], ask)
        t.js("() => [...document.querySelectorAll('#dialogOverlay button')].find((b) => b.textContent.trim() === 'Keep aligning').click()"); time.sleep(0.4)
        check(t, "align: 'Keep aligning' stays in the window, with everything as it was", t.js("() => !document.getElementById('csAlign').classList.contains('hidden') && document.getElementById('csAlignStep2').classList.contains('on')") and len(s3()["fields"]) == 4)
        # Esc na janela faz a mesma pergunta; Esc na pergunta é o "Keep aligning"
        t.page.keyboard.press("Escape"); time.sleep(0.5)
        e1 = t.js("() => !document.getElementById('dialogOverlay').classList.contains('hidden') && document.getElementById('dialogOverlay').textContent.includes('Leave without saving?')")
        t.page.keyboard.press("Escape"); time.sleep(0.5)
        e2 = t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden') && !document.getElementById('csAlign').classList.contains('hidden') && document.getElementById('csAlignStep2').classList.contains('on')")
        check(t, "align: Esc asks the same question, and Esc on the question is 'Keep aligning' (nothing is lost)", e1 and e2 and len(s3()["fields"]) == 4, (e1, e2))
        # Tocar a sequência: na própria tela, sem as referências por cima e sem as alças; ‹ pausa ›, Speed, Reverse loop
        bar_idle = t.js("() => [Math.round(document.getElementById('alignPlayBar').getBoundingClientRect().width), document.getElementById('alignPlayStop').disabled]")
        geo_idle = t.js("() => { const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }; const m = document.getElementById('csAlignMain'); return { top: r(m.querySelector('.rig-top')), stage: r(m.querySelector('.align-stage')), panel: r(m.querySelector('.align-panel')), strip: r(m.querySelector('.export-strip')), back: !!document.getElementById('alignBackStick'), keeps: r(document.getElementById('alignKeeps')) }; }")
        t.js("() => document.getElementById('alignPlay').click()")
        t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage.playing') && [...document.querySelectorAll('#csAlignMain .align-layer')].some((l) => l.style.visibility === 'visible')"), 10)
        pl = lambda: t.js("() => { const st = document.querySelector('#csAlignMain .align-stage'), ls = [...document.querySelectorAll('#csAlignMain .align-layer')]; return { stage: !!st, layers: ls.length, vis: ls.filter((l) => l.style.visibility === 'visible').length, refs: document.querySelectorAll('#csAlignMain .align-layer.align-ref').length, box: getComputedStyle(document.querySelector('#csAlignMain .align-box')).display, tools: getComputedStyle(document.getElementById('alignTools')).display, clip: document.querySelector('#csAlignMain .align-layers').style.clipPath.slice(0, 5), tag: document.querySelector('#csAlignMain .align-stage .crop-tag').textContent, where: document.querySelector('#csAlignMain .align-where').textContent, ctl: (document.querySelector('#csAlignMain .rig-play-ctl') || {}).textContent || '', stop: !document.getElementById('alignPlayStop').disabled, barW: Math.round(document.getElementById('alignPlayBar').getBoundingClientRect().width), play: !!document.getElementById('alignPlay'), panel: document.querySelector('#csAlignMain .align-panel').classList.contains('playing'), sel: [...document.querySelectorAll('#csAlignMain .export-strip li.frame')].findIndex((l) => l.classList.contains('selected')) }; }")
        d = pl()
        geo = lambda: t.js("() => { const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }; const m = document.getElementById('csAlignMain'); return { top: r(m.querySelector('.rig-top')), stage: r(m.querySelector('.align-stage')), panel: r(m.querySelector('.align-panel')), strip: r(m.querySelector('.export-strip')), back: !!document.getElementById('alignBackStick'), keeps: r(document.getElementById('alignKeeps')) }; }")
        check(t, "align, play the sequence: nothing changes place or height on entering the play mode, and 'Back to the stick values' stays", geo() == geo_idle and geo()["back"], (geo_idle, geo()))
        check(t, "align, play the sequence: it plays in the same screen (the editor stays), one photo at a time, with no reference photos over it",
              d["stage"] and d["layers"] == 4 and d["vis"] == 1 and d["refs"] == 0 and "as it will be after the alignment" in d["tag"] and "playing" in d["where"], d)
        check(t, "align, play the sequence: while it plays the handles, the tool bar and what is outside the canvas are hidden, and the panel on the right waits",
              d["box"] == "none" and d["tools"] == "none" and d["clip"] == "inset" and d["panel"], d)
        check(t, "align, play the sequence: Stop is always in the bar, off until it plays, so the bar keeps its size", bar_idle[1] is True and d["stop"] and d["barW"] == bar_idle[0], (bar_idle, d["barW"]))
        check(t, "align, play the sequence: in the same bar over the photo the play button becomes pause and Stop lights up", "Speed" in d["ctl"] and "Reverse loop" in d["ctl"] and "1.0x" in d["ctl"] and d["stop"] and not d["play"], d)
        tag0 = d["tag"]
        moved = t.wait(lambda: pl()["tag"] != tag0, 3)
        t.js("() => document.getElementById('alignPlayPause').click()"); time.sleep(0.2)
        d1 = pl(); time.sleep(0.7); d2 = pl()
        check(t, "align, play the sequence: it plays by itself, the thumbnails follow, and the pause button stops it", moved and d1["tag"] == d2["tag"] and d2["sel"] >= 0, (tag0, d1["tag"], d2["sel"]))
        t.page.keyboard.press("ArrowRight"); time.sleep(0.3)
        d3b = pl()
        check(t, "align, play the sequence: → goes one photo forward while paused", d3b["tag"] != d2["tag"] and d3b["vis"] == 1, (d2["tag"], d3b["tag"]))
        t.shot("align-step3-play")
        shown = d3b["sel"]
        t.js("() => document.getElementById('alignPlayStop').click()"); time.sleep(0.8)
        t.wait(lambda: t.js("() => !document.querySelector('#csAlignMain .align-wait')"), 10)
        d4b = pl()
        check(t, "align, play the sequence: Stop goes back to adjusting on the photo that was showing (handles, tools and references back)",
              d4b["play"] and not d4b["stop"] and d4b["box"] != "none" and d4b["tools"] != "none" and not d4b["panel"] and d4b["where"].startswith("Camera %02d of 04" % (shown + 1)), (shown, d4b))
        # Janela com pouca altura: a barra de ferramentas se reorganiza em colunas e cabe inteira na foto grande; a
        # barra de tocar quebra de linha quando a foto grande é estreita
        vp = t.page.viewport_size
        t.page.set_viewport_size({"width": vp["width"], "height": 600}); time.sleep(0.8)
        t.page.mouse.move(sb0["x"] + 4, t.page.locator("#csAlignMain .align-stage").bounding_box()["y"] + 60); time.sleep(0.5)
        fit = t.js("() => { const s = document.querySelector('#csAlignMain .align-stage').getBoundingClientRect(), tb = document.getElementById('alignTools'), bs = [...tb.querySelectorAll('button')].map((b) => b.getBoundingClientRect()); return { stage: Math.round(s.height), cols: getComputedStyle(tb).getPropertyValue('--cols').trim(), n: bs.length, inside: bs.every((b) => b.top >= s.top - 0.5 && b.bottom <= s.bottom + 0.5 && b.left >= s.left - 0.5), near: document.querySelector('#csAlignMain .align-stage').classList.contains('tools-near') }; }")
        check(t, "align tools, short window: the tool bar reorganises into more columns and every button stays inside the big photo", fit["near"] and fit["n"] >= 8 and fit["inside"] and int(fit["cols"] or 1) >= 2, fit)
        t.shot("align-step3-short")
        t.page.set_viewport_size({"width": 900, "height": vp["height"]}); time.sleep(0.8)
        sbn = t.page.locator("#csAlignMain .align-stage").bounding_box()
        t.page.mouse.move(sbn["x"] + sbn["width"] / 2, sbn["y"] + 5); time.sleep(0.5)
        fitp = t.js("() => { const s = document.querySelector('#csAlignMain .align-stage').getBoundingClientRect(), b = document.getElementById('alignPlayBar').getBoundingClientRect(); return [Math.round(s.width), b.left >= s.left - 0.5 && b.right <= s.right + 0.5, Math.round(b.height)]; }")
        check(t, "align, play bar, narrow window: the controls wrap and stay inside the big photo", fitp[1], fitp)
        t.shot("align-step3-narrow")
        t.page.set_viewport_size(vp); time.sleep(0.8)
        # Clicar na foto grande enquanto toca sai do modo de tocar
        t.js("() => document.getElementById('alignPlay').click()")
        t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage.playing')"), 10); time.sleep(0.4)
        sb = t.page.locator("#csAlignMain .align-stage").bounding_box()
        t.page.mouse.click(sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2); time.sleep(0.7)
        check(t, "align, play the sequence: a click on the big photo while it plays leaves the play mode", pl()["play"] and not t.js("() => !!document.querySelector('#csAlignMain .align-stage.playing')"), pl()["where"])
        # Clicar, segurar e arrastar enquanto toca: sai do modo de tocar e o mesmo gesto já desloca a vista
        t.wait(lambda: t.js("() => !document.querySelector('#csAlignMain .align-wait')"), 10)
        t.js("() => document.getElementById('alignPlay').click()")
        t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage.playing') && [...document.querySelectorAll('#csAlignMain .align-layer')].some((l) => l.style.visibility === 'visible')"), 10); time.sleep(0.4)
        cx0 = lambda: t.js("() => { const r = [...document.querySelectorAll('#csAlignMain .align-ratio, #csAlignMain .crop-ratio, #csAlignMain .align-ratio-cand')].find((x) => x.getBoundingClientRect().width > 0); return r ? Math.round(r.getBoundingClientRect().left) : null; }")  # (sem proporção: os canvases possíveis)
        x0 = cx0()
        px, py = sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] * 0.7
        t.page.mouse.move(px, py); t.page.mouse.down(); t.page.mouse.move(px + 20, py + 4); t.page.mouse.move(px + 60, py + 8); time.sleep(0.3)
        mid = [t.js("() => !!document.querySelector('#csAlignMain .align-stage.playing')"), cx0(), t.js("() => getComputedStyle(document.querySelector('#csAlignMain .align-stage')).cursor")]
        t.page.mouse.up(); time.sleep(0.4)
        check(t, "align, play the sequence: press, hold and drag on the big photo while it plays stops the play and the same gesture pans the view (closed hand)",
              x0 is not None and mid[0] is False and mid[1] is not None and 50 <= mid[1] - x0 <= 70 and mid[2] == "grabbing" and pl()["play"], (x0, mid))
        t.page.keyboard.press("Control+0"); time.sleep(0.3)
        t.js("() => document.querySelectorAll('#csAlignMain .export-strip li.frame')[0].click()"); time.sleep(0.6)
        # Ajuste na mão: Rotate + na câmera 01; o rodapé conta, Ctrl+Z desfaz, "Back to the stick values" também
        t.wait(lambda: t.js("() => !document.querySelector('#csAlignMain .align-wait')"), 10)
        # Edição global: girar amplia todas para cobrir o canvas e, voltando o giro, o tamanho volta (não cresce a cada
        # giro; vídeo do dono, 2026-12-11)
        setrot = lambda v: (t.js("(v) => { const i = document.querySelectorAll('#csAlignMain .align-ctl input')[3]; i.value = String(v); i.dispatchEvent(new Event('change', { bubbles: true })); }", v), time.sleep(0.5))
        gf = lambda: [float(x) for x in s3()["fields"]]
        t.js("() => document.querySelector('#csAlignMain .align-all-btn').click()"); time.sleep(0.5)
        g0 = gf()
        setrot(g0[3] + 9); g1 = gf()
        setrot(g0[3] - 7); g2 = gf()
        setrot(g0[3]); g3 = gf()
        check(t, "align, step 3, edit all: turning enlarges every photo to cover the canvas and turning back brings the size back", g1[2] > g0[2] + 1 and g2[2] > g0[2] + 1 and abs(g3[2] - g0[2]) < 0.15, (g0, g1, g2, g3))
        for _ in range(3): t.page.keyboard.press("Control+z"); time.sleep(0.5)
        t.js("() => document.querySelector('#csAlignMain .align-all-btn').click()"); time.sleep(0.5)
        f0 = s3()["fields"]
        rb = t.js("() => { const b = [...document.querySelectorAll('#csAlignMain .align-ctl')].find((r) => /Rotate/.test(r.textContent)).querySelectorAll('button')[1].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }")
        for _ in range(6):
            t.page.mouse.click(rb[0], rb[1]); time.sleep(0.12)
        time.sleep(0.5)
        d4 = s3()
        check(t, "align, step 3: adjusting a photo by hand changes its value, the footer counts it and 'Back to the stick values' lights up",
              abs(float(d4["fields"][3]) - float(f0[3]) - 0.3) < 0.011 and d4["note"] == "|1" and not d4["back"], (f0, d4))
        t.shot("align-step3-adjusted")
        t.page.keyboard.press("ArrowRight"); time.sleep(0.5)
        t.page.keyboard.press("Control+z"); time.sleep(0.6)
        d5 = s3()
        check(t, "align, step 3: Ctrl+Z takes the last adjustment back and returns to the photo where it was made (as in Export)", d5["where"].startswith("Camera 01 of 04") and abs(float(d5["fields"][3]) - float(f0[3]) - 0.25) < 0.011, (d5["where"], d5["fields"]))
        t.js("() => document.getElementById('alignBackStick').click()"); time.sleep(0.6)
        d6 = s3()
        check(t, "align, step 3: 'Back to the stick values' drops the adjustments", d6["fields"] == f0 and d6["note"] == "|0" and d6["back"], d6)
        # De novo, e fica: o que for salvo tem de ser a receita da haste com este giro a mais só na câmera 01
        for _ in range(4):
            t.page.mouse.click(rb[0], rb[1]); time.sleep(0.12)
        time.sleep(0.5)
        hand_rot = float(s3()["fields"][3])
        ed1 = [float(x) for x in s3()["fields"]]
        t.page.keyboard.press("ArrowRight"); time.sleep(0.6)
        ed2 = [float(x) for x in s3()["fields"]]
        check(t, "align, step 3: → goes to the next camera (the adjusted one is marked in the thumbnails)", s3()["where"].startswith("Camera 02 of 04") and t.js("() => document.querySelectorAll('#csAlignMain .export-strip li.frame.aligned').length") == 1, s3()["where"])
        t.shot("align-step3")
        # Janela estreita (protótipo K3, 2026-11-26): os avisos viram uma etiqueta com a contagem e o Keeps encurta
        vp = t.page.viewport_size
        topst = lambda: t.js("() => { const top = document.querySelector('#csAlignMain .rig-top'); return { compact: top.classList.contains('compact'), h: top.offsetHeight, vis: [...top.querySelectorAll('.align-auto > *')].filter((e) => !e.classList.contains('hidden')).map((e) => e.textContent) }; }")
        w0 = topst()
        t.js("() => { const k = document.getElementById('alignKeeps'); const c = document.createElement('span'); c.className = 'al-chip'; c.id = 'csAlignUneven'; c.textContent = 'Marks not at equal distances'; c.dataset.itip = 'Probe.'; k.before(c); }")
        t.page.set_viewport_size({"width": 1000, "height": vp["height"]}); time.sleep(0.8)
        w1 = topst()
        t.page.hover("#csAlignWarns"); time.sleep(0.3)
        wp = t.js("() => (document.getElementById('csAlignWarnPop') || {}).textContent || ''")
        t.page.mouse.move(5, 5); time.sleep(0.2)
        t.page.set_viewport_size(vp); time.sleep(0.8)
        w2 = topst()
        t.js("() => { const c = document.getElementById('csAlignUneven'); if (c) c.remove(); window.dispatchEvent(new Event('resize')); }"); time.sleep(0.3)
        w3 = topst()  # (sem a etiqueta de teste: com a da ampliação a mais, quatro avisos não cabem nem na janela larga)
        check(t, "align, step 3, narrow window: the top row stays on one line, the warnings join in '2 warnings' (the list opens on hover) and Keeps gets short; wide again, the full texts are back",
              not w0["compact"] and w1["compact"] and w1["h"] == w0["h"] and re.match(r"^[23] warnings$", w1["vis"][0] or "") and re.match(r"^Keeps \d+%$", w1["vis"][1] or "") and "Mixed ratios" in wp and "Uneven marks" in wp and "Camera 02 shot 16:9" in wp
              and ((not w2["compact"] and "Marks not at equal distances" in w2["vis"]) or re.match(r"^\d warnings$", w2["vis"][0] or "")) and not w3["compact"] and re.match(r"^Keeps \d+% of each photo$", w3["vis"][-2] if "enlarged" not in w3["vis"][-2] else w3["vis"][-3]), (w0, w1, wp, w2, w3))
        # Bloco New sessions (protótipo A1; decisões B e S4 do dono, 2026-11-26): a câmera 02 fotografa em 16:9 e as
        # outras em 3:2, então "As shot" não vale e é preciso escolher uma proporção antes de salvar
        r0 = rig_state(t)
        check(t, "align, step 3: with cameras in different shapes, New sessions offers the ratios with As shot unavailable and nothing chosen",
              r0["title"] == "New sessions" and r0["seg"] == "3:2 4:3 16:9 1:1" and r0["save"] == "Save alignment", r0)
        # Sem proporção: borda do canvas tracejada; o Save avisa em âmbar, rola até a Aspect ratio e a faz piscar (2026-12-09)
        dash = t.js("() => { const st = document.querySelector('#csAlign .align-stage'); const c = [...st.querySelectorAll('.align-ratio-cand')]; return [st.classList.contains('ratio-open'), c.map((x) => x.dataset.ratio).sort().join(' '), c.every((x) => getComputedStyle(x).borderTopStyle === 'dashed'), getComputedStyle(st.querySelector('.align-ratio')).display]; }")
        t.shot("align-ratio-cands")
        # Regra global das explicações: a caixa do "?" nunca fica cortada pela borda da janela (dono, 2026-12-11)
        vp = t.page.viewport_size
        t.page.set_viewport_size({"width": vp["width"], "height": 520}); time.sleep(0.5)
        cut = []
        for k in range(t.js("() => document.querySelectorAll('#csAlignMain .info-tip').length")):
            box = t.js("(k) => { const e = document.querySelectorAll('#csAlignMain .info-tip')[k]; e.scrollIntoView({ block: 'end' }); const r = e.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight ? [r.left + r.width / 2, r.top + r.height / 2] : null; }", k)
            if not box: continue
            t.page.mouse.move(box[0], box[1]); time.sleep(0.25)
            b = t.js("(k) => { const x = document.querySelectorAll('#csAlignMain .info-tip')[k].querySelector('.info-tip-text'); const r = x.getBoundingClientRect(); return [getComputedStyle(x).display, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom), innerWidth, Math.round(Math.min(innerHeight, document.getElementById('log').getBoundingClientRect().top))]; }", k)
            cut.append((k, b, b[0] != "none" and b[1] >= 0 and b[2] >= 0 and b[3] <= b[5] and b[4] <= b[6] and b[3] - b[1] <= 480))
        t.page.mouse.move(5, 5)
        check(t, "tips: in a short window the box of every ? of Align cameras, step 3, fits whole inside the window, above the Activity bar", len(cut) >= 1 and all(c[2] for c in cut), cut)
        t.page.set_viewport_size(vp); time.sleep(0.5)
        t.js("() => [...document.querySelectorAll('#csAlign button')].find((x) => x.textContent.trim() === 'Save alignment').click()"); time.sleep(0.3)
        sv = t.js("() => { const ts = [...document.querySelectorAll('.toast')].pop(); const row = document.querySelector('#alignNewSessions .al-ratio-row'); return [ts ? ts.classList.contains('kind-warn') && /Choose an aspect ratio/.test(ts.textContent) : false, !!row && row.classList.contains('al-ratio-flash'), !document.getElementById('csAlign').classList.contains('hidden')]; }")
        check(t, "align, step 3: no ratio chosen: the four possible canvases dashed in amber, each with its name; Save alignment shows an amber notice, flashes Aspect ratio and stays", dash[0] and len(dash[1].split()) == 4 and dash[2] and dash[3] == "none" and sv == [True, True, True], (dash, sv))
        check(t, "align, step 3: the Mixed ratios label next to Keeps says which camera and asks for a ratio", "Camera 02 shot 16:9; the others 3:2." in r0["mixed"] and "Choose an aspect ratio in New sessions" in r0["mixed"], r0["mixed"])
        rig_ratio(t, "16:9")
        r1 = rig_state(t)
        rig_ratio(t, "3:2")
        r2 = rig_state(t)
        check(t, "align, step 3: choosing a ratio changes the canvas and Keeps, and Save alignment lights up", "(16:9)" in r1["canvas"] and "(3:2)" in r2["canvas"] and r1["keeps"] != r2["keeps"] and r2["seg"] == "3:2* 4:3 16:9 1:1" and r2["save"] == "Save alignment" and "cropped to 3:2" in r2["mixed"], (r1, r2))
        check(t, "align, step 3: the adjustment made by hand survives the change of ratio (same rotation, still counted)", abs(float(s3()["fields"][3]) - ed2[3]) < 0.011 and s3()["note"] == "|1", (s3()["fields"], ed2, s3()["note"]))
        t.page.keyboard.press("Control+z"); time.sleep(1.0)
        r3 = rig_state(t)
        t.page.keyboard.press("Control+Shift+z"); time.sleep(1.0)
        r4 = rig_state(t)
        check(t, "align, step 3: Ctrl+Z and Ctrl+Shift+Z undo and redo the ratio", r3["seg"] == "3:2 4:3 16:9* 1:1" and r4["seg"] == r2["seg"], (r3["seg"], r4["seg"]))
        # Flip também no Align cameras: fica no alinhamento da câmera (decisão do dono, 2026-12-16)
        fl0 = t.js("() => { const r = document.querySelector('#csAlign .flip-row'); return r ? [...r.querySelectorAll('.flip-btn')].map(b => [b.title, b.classList.contains('on')]).concat([[r.querySelector('.flip-all').title]]) : null; }")
        flon = lambda: t.js("() => [...document.querySelectorAll('#csAlign .flip-btn')].map(b => b.classList.contains('on'))")
        rbtn = lambda label: (t.js("(l) => [...document.querySelectorAll('#csAlign .align-resets button')].find(b => b.textContent.trim() === l).click()", label), time.sleep(0.7))
        t.js("() => document.querySelector('#csAlign .flip-btn[data-flip=h]').click()"); time.sleep(0.5)
        t.js("() => document.querySelector('#csAlign .flip-btn[data-flip=v]').click()"); time.sleep(0.5)
        both_on = flon(); rbtn("Reset photo"); after_one = flon()
        t.js("() => document.querySelector('#csAlign .flip-btn[data-flip=h]').click()"); time.sleep(0.5)
        t.js("() => document.querySelector('#csAlign .flip-all').click()"); time.sleep(0.6)
        nflip = lambda: t.js("() => document.querySelectorAll('#csAlign .export-strip .frame .frame-flip').length")
        all_on = nflip(); rbtn("Reset all"); after_all = [flon(), nflip()]
        check(t, "align, step 3: Reset photo takes the flip of that camera off (both ways at once), and Reset all takes the flip off every camera",
              both_on == [True, True] and after_one == [False, False] and all_on == 4 and after_all == [[False, False], 0], (both_on, after_one, all_on, after_all))
        # (o Reset all também tirou o ajuste à mão de que o resto do cenário precisa: volta atrás e tira o espelhamento de todas)
        t.undo(); time.sleep(0.7)
        t.js("() => document.querySelector('#csAlign .flip-btn[data-flip=h]').click()"); time.sleep(0.5)
        t.js("() => document.querySelector('#csAlign .flip-all').click()"); time.sleep(0.6)
        t.js("() => document.querySelector('#csAlign .flip-btn[data-flip=h]').click()"); time.sleep(0.6)
        fl1 = t.js("() => [[...document.querySelectorAll('#csAlign .flip-btn')].map(b => b.classList.contains('on')), document.querySelector('#csAlign .align-where').textContent, [...document.querySelectorAll('#csAlign .align-layer img')].some(l => /scale\\(-1, 1\\)/.test(l.style.transform))]")
        check(t, "align, step 3: Flip is here too (of the camera, with 'Apply to all' for every camera); turning it on mirrors the photo of this camera",
              bool(fl0) and fl0[0] == ["Flip the photos of this camera left to right", False] and fl0[2] == ["Give every camera the flip of this one"] and fl1[0] == [True, False] and fl1[2], (fl0, fl1))
        t.button("Save alignment")
        time.sleep(0.6)
        rig = json.load(open(os.path.join(t.project, "stillpoint-rig.json")))
        al = rig.get("alignment") or {}
        check(t, "align: the flip is saved with the alignment of that camera only", sorted(c.get("flip", 0) for c in al.get("cameras", [])) == [0, 0, 0, 1], [(c.get("camera"), c.get("flip", 0)) for c in al.get("cameras", [])])
        check(t, "align: the ratio of the new sessions is saved with the alignment", al.get("ratio") == "3:2" and al.get("orient", "") == "", (al.get("ratio"), al.get("orient")))
        byo = sorted(al.get("cameras", []), key=lambda c: c.get("order", 0))
        check(t, "align: the photo adjusted by hand is saved with its new rotation; the others keep the values from the stick",
              len(byo) == 4 and abs(byo[0]["rot"] - hand_rot) < 0.006 and all(abs(c["rot"]) < abs(hand_rot) or abs(c["rot"] - hand_rot) > 0.05 for c in byo[1:]), [(c.get("order"), c.get("rot"), c.get("scale")) for c in byo])
        logged = t.js("() => [...document.querySelectorAll('li')].map((l) => l.textContent).filter((x) => /Cameras aligned \\(/.test(x)).pop() || ''")
        check(t, "align: the Activity says how many were adjusted by hand", "(4 cameras, 1 adjusted by hand)" in logged, logged)
        check(t, "align: the alignment is saved with the project (stillpoint-rig.json), one entry per camera, by serial number",
              len(al.get("cameras", [])) == 4 and all(c.get("serial") and len(c.get("marks", [])) == 3 for c in al["cameras"]), al.get("cameras"))
        check(t, "align: after saving, back in the main window (Camera settings closed)",
              t.js("() => !document.querySelector('.cs-sheet').classList.contains('aligning') && document.getElementById('camSettingsOverlay').classList.contains('hidden')"))
        # Com alinhamento guardado, o botão abre antes uma janela de aviso (pedido do dono, 2026-11-24)
        t.js("() => document.getElementById('alignBtn').click()")
        time.sleep(0.8)
        d = t.js("() => { const o = document.getElementById('dialogOverlay'); return { open: !o.classList.contains('hidden'), text: o.textContent, btns: [...o.querySelectorAll('button')].map((b) => b.textContent.trim()), aligning: document.querySelector('.cs-sheet').classList.contains('aligning'), behind: !document.getElementById('camSettingsOverlay').classList.contains('hidden') }; }")
        check(t, "align: with a saved alignment, a window warns before opening, over the main window (date, 'replaces that one when you save', Cancel / Align cameras)",
              d["open"] and not d["aligning"] and not d["behind"] and "This project already has an alignment" in d["text"] and "The cameras were aligned on " in d["text"] and "replaces that one when you save" in d["text"] and d["btns"] == ["Cancel", "Align cameras"], d)
        t.js("() => [...document.querySelectorAll('#dialogOverlay button')].find((b) => b.textContent.trim() === 'Cancel').click()")
        time.sleep(0.3)
        check(t, "align: Cancel in that window leaves everything as it was (back in the main window)", t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden') && !document.querySelector('.cs-sheet').classList.contains('aligning') && document.getElementById('camSettingsOverlay').classList.contains('hidden')"))
        # Align cameras (na janela) › Fire › Fire again: as marcas são achadas sozinhas (pela foto de referência guardada)
        align_open(t)
        t.button("Fire")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 30)
        check(t, "align: a new alignment starts without marks (click them again)", t.wait(lambda: t.js("() => /Click the three marks/.test(document.getElementById('csAlignMain').textContent)"), 10))
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        time.sleep(0.5)
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for (x, y) in centers:
            t.page.mouse.click(box["x"] + x * box["width"], box["y"] + y * box["height"])
            time.sleep(0.25)
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && ![...document.querySelectorAll('#csAlignMain .cs-tag')].some(e => e.textContent === 'Marks not found')"), 60)
        t.button("Fire again")
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && ![...document.querySelectorAll('#csAlignMain .cs-tag')].some(e => e.textContent === 'Marks not found') && !/Finding|Taking/.test(document.getElementById('csAlignFoot').textContent + document.getElementById('csAlignMain').textContent)"), 60)
        check(t, "align: after Fire again, the marks are found in every new photo by themselves", ok)
        t.button("Cancel")
        check(t, "align: Cancel goes back without changing the saved alignment",
              t.js("() => !document.querySelector('.cs-sheet').classList.contains('aligning')") and json.load(open(os.path.join(t.project, "stillpoint-rig.json")))["alignment"]["savedAt"] == al["savedAt"])
        time.sleep(0.5)
        # Uma sessão nova guarda o alinhamento que valia
        s = t.shoot()
        t.dismiss()
        info = {}
        if s:
            p = os.path.join(t.originals(s), "session.json")
            info = json.load(open(p)) if os.path.exists(p) else {}
        check(t, "align: a new session keeps the alignment that was valid when it was shot (session.json)",
              (info.get("alignment") or {}).get("savedAt") == al.get("savedAt"), list(info.keys()))
        # Decisões B e M1 (2026-11-26): a sessão nasce com a proporção do alinhamento e a janela Mixed ratios não abre
        check(t, "align: a new session starts with the ratio saved with the alignment (session.json)", info.get("crop") == "3:2|0.500|0.500", info.get("crop"))
        tag = t.js("(n) => { const g = document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"] .ratio-tag.mixed'); return g ? g.dataset.itip : ''; }", s)
        nomix = t.js("(n) => { const li = document.querySelector('#sessionList li.folder[data-name=\"' + n + '\"]'), g = li.querySelector('.ratio-tag.mixed'); const b = g && g.itipBuild ? g.itipBuild() : null; const d = document.createElement('div'); if (b) d.appendChild(b); return [document.querySelectorAll('.mixed-tag').length, getComputedStyle(g).borderTopStyle, [...d.querySelectorAll('.list-tip-groups span')].map(x => x.textContent).join('|')]; }", s)
        check(t, "mixed ratios: no Mixed ratios tag anymore; the aspect ratio tag turns amber (dashed) and its tip lists each shape with its cameras",
              nomix[0] == 0 and nomix[1] == "dashed" and nomix[2].startswith("16:9|Camera 02|3:2|the other"), nomix)
        check(t, "align: with the cameras aligned, the Mixed ratios window does not open after the shot; the label stays in the list, with the crop",
              not t.mixed_asked and "Camera 02 shot 16:9" in (tag or "") and "Crop on export: 3:2" in (tag or ""), (t.mixed_asked, tag))
        # ---- Parte 4: o Export usa o alinhamento da sessão (Align photos, seletor Alignment) ----
        import math
        o = t.originals(s)
        files = sorted(f for f in os.listdir(o) if f.lower().endswith(".jpg"))
        marks = {f: _mark_centers(os.path.join(o, f)) for f in files}
        sizes = {f: Image.open(os.path.join(o, f)).size for f in files}
        # A medida das fotos vem do cabeçalho do arquivo (sem decodificar): tem de dar o tamanho real de cada uma
        got = t.js("(a) => Promise.all(a[1].map((f) => window.photoSize(a[0], f).then((r) => [f, r.width, r.height])))", [s, files])
        check(t, "photo sizes: read from the file header, they match the real size of every photo", all(sizes[f] == (w, h) for f, w, h in got) and len(got) == len(files), got)
        check(t, "photo queue: the session on screen can be put first (photoHurry)", t.js("(n) => typeof window.photoHurry === 'function' && window.photoHurry(n).then((r) => r === true)", s))
        def parse(text):
            out = {}
            for item in (text or "").split(";"):
                if ":" in item:
                    f, v = item.rsplit(":", 1)
                    out[f] = [float(x) for x in v.split(",")]
            return out
        def spread(text, only=(0, 1, 2)):
            # onde cada marca cai no canvas, em cada foto; devolve a maior distância entre câmeras (px)
            al = parse(text)
            worst = 0.0
            for k in only:
                pts = []
                for f in files:
                    w, h = sizes[f]
                    dx, dy, sc, rot = (al.get(f) or [0, 0, 1, 0])[:4]
                    x, y = marks[f][k][0] * w - w / 2, marks[f][k][1] * h - h / 2
                    r = math.radians(rot)
                    pts.append((dx + sc * (x * math.cos(r) - y * math.sin(r)), dy + sc * (x * math.sin(r) + y * math.cos(r))))
                for a in pts:
                    for b in pts:
                        worst = max(worst, math.hypot(a[0] - b[0], a[1] - b[1]))
            return worst
        saved = lambda: (t.session(s) or {}).get("align") or ""
        before_px = spread("")
        t.page.click("#saveBtn")
        t.wait(lambda: t.export_open(), 5)
        time.sleep(0.6)
        t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
        time.sleep(0.4)
        t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
        time.sleep(0.6)
        t.js("() => [...document.querySelectorAll('#exportSettings .segmented:not(.orient-seg) button')].find(x => x.textContent.trim() === '16:9').click()")
        ok = t.wait(lambda: len(parse(saved())) == 4, 15)
        check(t, "export: a session shot with aligned cameras gets the alignment of the rig by itself (one entry per photo)", ok, saved())
        flips = sorted((x.rsplit(":", 1)[1].split(",") + ["0"] * 6)[5] for x in saved().split(";") if ":" in x)
        check(t, "export: ... and the photo of the camera flipped in the alignment comes flipped (the other three do not)", flips == ["0", "0", "0", "1"], saved())
        # O que foi ajustado na mão no passo 3 chega igual ao Export: mesma posição em relação ao tamanho, mesmo giro,
        # e a mesma relação de tamanho com a câmera 02 (o tamanho comum muda com a proporção escolhida)
        ex = parse(saved()); x1, x2 = ex.get(files[0]) or [0, 0, 1, 0], ex.get(files[1]) or [0, 0, 1, 0]
        rt = (abs(x1[0] / x1[2] - ed1[0] / (ed1[2] / 100)), abs(x1[1] / x1[2] - ed1[1] / (ed1[2] / 100)), abs(x1[3] - ed1[3]), abs(x1[2] / x2[2] - ed1[2] / ed2[2]))
        check(t, "export: the photo adjusted by hand in step 3 comes out as it was left there (position, rotation and size against camera 02)",
              rt[0] < 1.5 and rt[1] < 1.5 and rt[2] < 0.006 and rt[3] < 0.002, (rt, ed1, ed2, x1, x2))
        after_px, mid_px = spread(saved()), spread(saved(), (1,))
        # (a marca do meio fica no mesmo ponto; as de cima e de baixo, a poucos pixels: câmeras em alturas diferentes
        # veem a haste um pouco encurtada, e isso mover, girar e mudar o tamanho não desfaz)
        check(t, "export: with it, the middle mark lands on the same point in every photo (within 2 px) and the others within 20 px (before: far apart)",
              mid_px < 2 and after_px < 20 and before_px > 100, (round(before_px, 1), round(mid_px, 1), round(after_px, 1)))
        t.js("() => document.querySelector('#exportSettings .framing-align-btn').click()")
        time.sleep(1.5)
        sel = lambda: t.js("() => { const e = document.getElementById('alignModeSel'); return e ? [e.value, [...e.options].map(o => o.textContent).join('|')] : null; }")
        # (o "Back to automatic" saiu em 2026-12-16, escolha R2 do dono: o Reset all faz o mesmo. "back_off" passou a ler
        # se o seletor está sem o "· edited")
        back_off = lambda: t.js("() => { const s = document.getElementById('alignModeSel'); return !s ? null : document.getElementById('alignBackAuto') ? 'still there' : !/ · edited$/.test(s.options[0].textContent); }")
        v = sel()
        check(t, "Align photos: the Alignment selector shows 'Rig · date' and 'None', on Rig; nothing edited",
              bool(v) and v[0] == "rig" and v[1].startswith("Rig · ") and v[1].endswith("|None") and back_off() is True, (v, back_off()))
        kp = t.js("() => { const e = document.getElementById('alignKeeps'); return [e.textContent, e.classList.contains('warn')]; }")
        check(t, "Align photos: 'Keeps N% of the photos' next to Alignment, amber below 80%",
              kp[0].startswith("Keeps ") and kp[1] == (int(kp[0].split()[1].rstrip("%")) < 80), kp)
        # A conferência do alinhamento do rig sai nos detalhes técnicos da Activity ao entrar no Align photos; a haste
        # alinhada (haste × tamanho) tem de dar o mesmo em todas as câmeras
        tech = t.js("() => [...document.querySelectorAll('.log-list li')].map((l) => l.textContent).filter((x) => /Rig alignment check|aligned pole/.test(x))")
        poles = [float(re.search(r"aligned pole (\d+) px", x).group(1)) for x in tech if "aligned pole" in x]
        check(t, "Align photos: entering it logs the rig alignment check, and the aligned pole is the same in every camera",
              any("Rig alignment check" in x for x in tech) and len(poles) >= 3 and max(poles) - min(poles) <= max(poles) * 0.02, (poles, tech[-4:]))
        auto_text = saved()
        b = t.page.locator('#exportSettings .align-ctl', has_text="Size").locator("button").nth(1)
        b.click(modifiers=["Shift"])
        time.sleep(0.8)
        check(t, "Align photos: an adjustment on top marks the selector as edited", saved() != auto_text and back_off() is False)
        # Alinhamento diferente do rig (protótipos B e C, 2026-11-26): o seletor diz "· edited", a miniatura mexida tem
        # o quadrado e "Edited", e o This photo mostra a etiqueta e o valor do rig ao lado da caixa mudada
        marks = lambda: t.js("""() => { const s = document.getElementById('alignModeSel'), ex = document.getElementById('exportSettings');
            return { sel: s.options[0].textContent, amber: s.classList.contains('edited'),
              thumbs: [...ex.querySelectorAll('.export-strip > li')].map((l) => (l.querySelector('.frame-edit-dot') ? 'd' : '-') + (l.querySelector('.frame-edited') ? 'w' : '-')).join(' '),
              tag: [...ex.querySelectorAll('.align-edited-tag')].some((e) => !e.classList.contains('hidden') && e.offsetParent),
              notes: [...ex.querySelectorAll('.align-rig:not(.hidden)')].map((e) => e.closest('.align-ctl').querySelector('.align-lab').textContent + ':' + e.textContent),
              boxes: [...ex.querySelectorAll('.align-num.rig-edited')].length }; }""")
        m1 = marks()
        check(t, "Align photos: an edited photo is marked (selector '· edited' in amber, the square on its thumbnail (no word under it), 'Edited' tag and the rig value next to Size; with the anchor off the photo centre, Move changes too)",
              m1["sel"].endswith(" · edited") and m1["amber"] and m1["thumbs"].count("d-") == 1 and "w" not in m1["thumbs"] and m1["tag"] and any(re.match(r"Size:Rig \d+\.\d$", n) for n in m1["notes"]) and m1["boxes"] == len(m1["notes"]), m1)
        t.button("Reset all")
        check(t, "Align photos: 'Reset all' returns to the alignment of the rig", t.wait(lambda: saved() == auto_text and back_off() is True, 8), saved())
        time.sleep(0.6)
        m2 = marks()
        check(t, "Align photos: back on the alignment of the rig, the marks are gone", m2["sel"].startswith("Rig · ") and "edited" not in m2["sel"] and not m2["amber"] and "d" not in m2["thumbs"] and "w" not in m2["thumbs"] and not m2["tag"] and not m2["notes"] and m2["boxes"] == 0, m2)
        # "Reset all" e "Reset photo", com Rig escolhido, voltam ao alinhamento do rig (antes zeravam tudo: defeito
        # apontado pelo dono em 2026-11-26)
        reset = lambda name: t.js("(n) => [...document.querySelectorAll('#exportSettings .align-resets button')].find(b => b.textContent.trim() === n).click()", name)
        for name in ("Reset all", "Reset photo"):
            b.click(modifiers=["Shift"])
            time.sleep(0.8)
            changed = saved() != auto_text
            reset(name)
            check(t, "Align photos: with 'Rig', '%s' returns to the alignment of the rig (not to zero)" % name,
                  changed and t.wait(lambda: saved() == auto_text and back_off() is True, 8), saved())
        # Os dois destinos do reset (R2 do dono, 2026-12-16): seta pequena ao lado de cada botão; a lista tem "To the rig
        # alignment" e "as shot"
        more = lambda k: t.js("(k) => { const w = document.querySelectorAll('#exportSettings .align-resets .rs-split')[k], m = w.querySelector('.rs-more'), r = m.getBoundingClientRect(), b = w.getBoundingClientRect(); m.click(); return [Math.round(r.width), Math.round(r.height), Math.round(b.width)]; }", k)
        menu = lambda: t.js("() => [...document.querySelectorAll('.rs-menu .rs-a')].map((e) => e.textContent)")
        pick = lambda txt: t.js("(x) => [...document.querySelectorAll('.rs-menu .rs-item')].find((e) => e.querySelector('.rs-a').textContent === x).click()", txt)
        hb = more(0); time.sleep(0.3); mn = menu()
        gone = t.js("() => !document.getElementById('alignBackAuto')")
        pick("To the photo as shot"); time.sleep(1.0)
        one = [x for x in saved().split(";") if x and not x.startswith("@")]
        cur_file = t.js("() => document.querySelector('#exportSettings .export-strip > li.selected, #exportSettings .export-strip > li.on') ? 1 : 0")
        shot = [x for x in one if re.search(r":0\.01,0\.00,1\.00000,0\.000,", x)]
        fields = t.js("() => [...document.querySelectorAll('#exportSettings .align-ctl input')].slice(0, 4).map((i) => i.value)")
        check(t, "Align photos: with 'Rig', each reset has a small arrow (hitbox about 14 px) that opens the two destinations; 'To the photo as shot' leaves that photo with no move, size, rotation or flip, kept as an adjustment on top of the rig; 'Back to automatic' is gone",
              hb[0] <= 16 and hb[1] <= 18 and hb[0] < hb[2] / 4 and mn == ["To the rig alignment", "To the photo as shot"] and gone and len(shot) == 1 and back_off() is False and [float(x) for x in fields] == [0, 0, 100, 0], (hb, mn, gone, one, fields))
        more(0); time.sleep(0.3); pick("To the rig alignment")
        ok_rig = t.wait(lambda: saved() == auto_text and back_off() is True, 8)
        # N3 (dono, 2026-12-19): RIG | AS SHOT no lugar do menu; o Reset all não tem mais a seta
        seg = lambda: t.js("() => [[...document.querySelectorAll('#alignModeSeg button')].map((b) => b.textContent + (b.classList.contains('on') ? '*' : '')), (document.getElementById('alignModeWhen') || {}).textContent || '', !!document.querySelectorAll('#exportSettings .align-resets .rs-split')[1].querySelector('.rs-more'), getComputedStyle(document.getElementById('alignModeSel')).display]")
        sg0 = seg()
        t.js("() => [...document.querySelectorAll('#alignModeSeg button')].find((b) => b.dataset.v === 'none').click()"); time.sleep(1.2)
        mn2 = seg()
        v2 = sel()
        none_now = bool(v2) and v2[0] == "none" and all(re.search(r":0\.00,0\.00,1\.00000,0\.000,", x) for x in saved().split(";") if x and not x.startswith("@") and ":" in x)
        t.js("() => [...document.querySelectorAll('#alignModeSeg button')].find((b) => b.dataset.v === 'rig').click()")
        back_rig = t.wait(lambda: saved() == auto_text, 8)
        check(t, "Align photos: 'To the rig alignment' goes back to the rig; Alignment is two buttons, RIG | AS SHOT, with the date beside them (no menu), and Reset all has no arrow; AS SHOT leaves every photo as it came out and RIG brings the rig back",
              ok_rig and sg0[0] == ["Rig*", "As shot"] and re.match(r"^\w{3} \d", sg0[1] or "") and sg0[2] is False and sg0[3] == "none" and mn2[0] == ["Rig", "As shot*"] and none_now and back_rig, (ok_rig, sg0, mn2, v2, saved()))
        b.click(modifiers=["Shift"]); time.sleep(0.8); reset("Reset photo"); t.wait(lambda: saved() == auto_text, 8)
        t.undo()
        check(t, "Align photos: undo of 'Reset photo' brings the adjustment back in one step", t.wait(lambda: saved() != auto_text and len(parse(saved())) == 4, 8), saved())
        t.button("Reset all")
        t.wait(lambda: saved() == auto_text, 8)
        # Âncora (AN2): a grade no título, o losango na foto, e Size e Rotate em volta dela (o ponto não sai do lugar)
        amark = lambda: t.js("() => { const m = document.querySelector('#exportSettings .align-anchor-mark').getBoundingClientRect(); return [Math.round(m.left), Math.round(m.top)]; }")
        agrid = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .align-anchor-dot')].map((d) => (d.classList.contains('on') ? 'X' : '.')).join('')")
        fvals = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .align-ctl .align-num')].map((i) => parseFloat(i.value))")
        time.sleep(0.6)
        t.page.click("#exportSettings .align-anchor-btn")   # (o ícone da âncora abre a caixa com as opções)
        time.sleep(0.4)
        pop = t.js("() => { const p = document.querySelector('#exportSettings .align-anchor-pop'); return { open: !p.classList.contains('hidden'), seg: [...p.querySelectorAll('.align-anchor-ref')].map((b) => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')), dots: p.querySelectorAll('.align-anchor-dot').length, lab: !!p.querySelector('.align-anchor-lab'), note: p.querySelector('.align-anchor-note').textContent, round: getComputedStyle(p.querySelector('.align-anchor-dot')).borderRadius }; }")
        check(t, "anchor: the anchor icon opens the box with the Photo / Canvas switch (Canvas on: the anchor starts on the canvas centre), one grid of 9 square points and the note", pop["open"] and pop["seg"] == ["Photo", "Canvas*"] and pop["dots"] == 9 and pop["lab"] is False and "stays on this point of the canvas" in pop["note"] and pop["round"] == "0px" and agrid() == "....X....", pop)
        # Canvas: um ponto da grade põe a âncora nesse ponto do canvas, e ela fica lá quando a foto anda (R2)
        t.page.click("#exportSettings .align-anchor-dot:nth-child(1)"); time.sleep(0.4)
        cref = t.js("() => { const m = document.querySelector('#exportSettings .align-anchor-mark').getBoundingClientRect(), f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [Math.round(m.left - f.left), Math.round(m.top - f.top)]; }")
        cg = agrid(); t.page.keyboard.press("Escape"); time.sleep(0.2)
        t.page.locator('#exportSettings .align-ctl', has_text="Move X").locator("button").nth(1).click(); time.sleep(0.4)
        cref2 = t.js("() => { const m = document.querySelector('#exportSettings .align-anchor-mark').getBoundingClientRect(), f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [Math.round(m.left - f.left), Math.round(m.top - f.top)]; }")
        t.page.keyboard.press("Control+z"); time.sleep(0.4)
        check(t, "anchor, Canvas: a point of the grid puts the anchor on that point of the canvas, and it stays there when the photo moves", abs(cref[0]) <= 2 and abs(cref[1]) <= 2 and cref2 == cref and cg == "X........", (cref, cref2, cg))
        # Photo: a âncora não sai do lugar ao trocar; a grade vira círculos e passa a ser da foto
        if t.js("() => document.querySelector('#exportSettings .align-anchor-pop').classList.contains('hidden')"): t.page.click("#exportSettings .align-anchor-btn"); time.sleep(0.2)
        m0 = amark(); t.page.click("#exportSettings .align-anchor-ref[data-ref=photo]"); time.sleep(0.4)
        ph = t.js("() => { const p = document.querySelector('#exportSettings .align-anchor-pop'); return [[...p.querySelectorAll('.align-anchor-ref')].map((b) => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')).join(' '), getComputedStyle(p.querySelector('.align-anchor-dot')).borderRadius]; }")
        check(t, "anchor, Photo: switching keeps the anchor where it is; the grid turns into circles of the photo", ph == ["Photo* Canvas", "50%"] and amark() == m0, (ph, m0, amark()))
        t.page.click("#exportSettings .align-anchor-dot:nth-child(5)")
        time.sleep(0.6)
        a0, v0 = amark(), fvals()
        check(t, "anchor: the grid in the box puts the anchor on a point of the photo (centre) and lights that square", agrid() == "....X...." and len(parse(saved())) == 4 and ",0.5000,0.5000" in saved(), (agrid(), saved()))
        # Com Ctrl (⌘): pontos do canvas (quadrados) e da foto (círculos), cruz do centro, e o nome do ponto preso (K2)
        fc = t.js("() => { const f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [f.left, f.top]; }")
        t.page.mouse.move(a0[0], a0[1]); t.page.mouse.down(); t.page.keyboard.down("Control")
        t.page.mouse.move(fc[0] + 5, fc[1] + 4, steps=4); time.sleep(0.2)
        k2 = t.js("() => { const s = document.querySelector('#exportSettings .align-snap'); return [getComputedStyle(s).display !== 'none', s.querySelectorAll('rect.snap-pt').length, s.querySelectorAll('circle.snap-pt').length, s.querySelectorAll('.snap-mid').length, s.querySelectorAll('.snap-at').length, (s.querySelector('.snap-text') || {}).textContent || '', [...s.querySelectorAll('line')].every((l) => getComputedStyle(l).strokeDasharray === 'none')]; }")
        ak2 = amark()
        hv = t.js("() => getComputedStyle(document.querySelector('#exportSettings .align-handle-tl')).visibility")
        tg = t.js("() => document.querySelector('#exportSettings .align-anchor-tag').textContent")
        # (prende também só numa linha do canvas: a borda esquerda, longe dos pontos)
        fh = t.js("() => document.querySelector('#exportSettings .align-ratio').getBoundingClientRect().height")
        t.page.mouse.move(fc[0] + 6, fc[1] + fh * 0.27, steps=3); time.sleep(0.2)
        ae = amark(); edge = [abs(ae[0] - fc[0]) <= 3 and abs(ae[1] - (fc[1] + fh * 0.27)) <= 3, t.js("() => document.querySelectorAll('#exportSettings .align-snap .snap-at').length")]
        edge[0] = edge[0] and edge[1] == 1
        # (fora do canvas também: à esquerda dele, na altura da borda de cima; a linha âmbar vai até o limite da foto)
        t.page.mouse.move(fc[0] - 60, fc[1] + 5, steps=3); time.sleep(0.2)
        ao = amark(); ln = t.js("() => { const l = document.querySelector('#exportSettings .align-snap .snap-at'); return l ? Math.min(+l.getAttribute('x1'), +l.getAttribute('x2')) + document.querySelector('#exportSettings .align-stage').getBoundingClientRect().left : null; }")
        # (fora do canvas as linhas dele não prendem mais: a âncora fica onde o mouse está; dono, 2026-12-10)
        edge[0] = edge[0] and abs(ao[1] - (fc[1] + 5)) <= 2 and abs(ao[0] - (fc[0] - 60)) <= 3 and ln is None
        t.page.keyboard.up("Control"); time.sleep(0.15)
        off = t.js("() => getComputedStyle(document.querySelector('#exportSettings .align-snap')).display")
        t.page.mouse.move(a0[0], a0[1], steps=3); t.page.mouse.up(); time.sleep(0.4)
        check(t, "anchor + Ctrl: the 9 points of the canvas (squares) and of the photo (circles) and the cross of the canvas show; it snaps to the lines of the canvas (one tag only, with the place); gone when the key is released",
              k2 == [True, 9, 9, 2, 2, "", True] and abs(ak2[0] - fc[0]) <= 3 and abs(ak2[1] - fc[1]) <= 3 and tg == "Anchor · canvas top left" and hv == "hidden" and edge[0] and off == "none", (k2, ak2, fc, tg, edge, off))
        # Chave pequena ao lado do ícone da âncora: prendeu num ponto do canvas, a referência virou Canvas; a chave
        # troca de volta para Photo sem tirar a âncora do lugar (pedido do dono, 2026-12-11)
        quick = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .align-anchor-quick .align-anchor-qref')].map((b) => b.dataset.ref + (b.classList.contains('on') ? '*' : '')).join(' ')")
        q1, mq = quick(), amark()
        t.js("() => document.querySelector('#exportSettings .align-anchor-quick .align-anchor-qref[data-ref=photo]').click()"); time.sleep(0.4)
        q2 = quick()
        check(t, "anchor switch next to the icon: snapping to a point of the canvas turns the reference to Canvas; the switch turns it back to Photo, anchor in place", q1 == "photo canvas*" and q2 == "photo* canvas" and amark() == mq and all(abs(float(v) - 0.5) < 0.01 for v in saved().split(";")[0].split(",")[-2:]), (q1, q2, mq, amark(), saved()))
        t.page.mouse.move(a0[0], a0[1]); t.page.mouse.down(); t.page.mouse.move(a0[0] - 160, a0[1] - 120, steps=4); t.page.mouse.up()
        time.sleep(0.6)
        a1 = amark()
        check(t, "anchor: dragging the mark on the photo moves the anchor freely (no square lit), and the photo stays", abs(a1[0] - (a0[0] - 160)) <= 2 and abs(a1[1] - (a0[1] - 120)) <= 2 and agrid() == "........." and fvals() == v0, (a0, a1, agrid(), fvals(), v0))
        b.click(modifiers=["Shift"])
        time.sleep(0.6)
        t.page.locator('#exportSettings .align-ctl', has_text="Rotate").locator("button").nth(1).click(modifiers=["Shift"])
        time.sleep(0.6)
        a2, v2 = amark(), fvals()
        check(t, "anchor: Size and Rotate act around it (the anchor stays where it was on the screen; Move X and Move Y follow)",
              abs(a2[0] - a1[0]) <= 1 and abs(a2[1] - a1[1]) <= 1 and v2[2] != v0[2] and v2[3] != v0[3] and (v2[0] != v0[0] or v2[1] != v0[1]), (a1, a2, v0, v2))
        t.button("Reset all")
        t.wait(lambda: saved() == auto_text, 8)
        time.sleep(0.6)
        # Edição global (G2): o botão da barra de ferramentas; ligado, a mudança numa foto vale para todas, como a
        # mesma mudança em volta da âncora do canvas; sem lugar em alguma, todas vão até onde a mais apertada deixa
        nums = lambda: [[float(v) for v in x.split(":")[1].split(",")[:4]] for x in saved().split(";") if ":" in x]
        g0 = nums()
        t.js("() => document.querySelector('#exportSettings .align-all-btn').click()")  # (pelo código: a âncora pode ficar por cima do botão)
        time.sleep(0.5)
        gs = t.js("() => { const ex = document.getElementById('exportSettings'), blk = ex.querySelector('.align-block.all-on'); return { on: ex.querySelector('.align-all-btn').classList.contains('on'), title: blk ? blk.querySelector('h3').firstChild.textContent : '', cur: blk ? blk.querySelector('.align-cur').textContent : '', strip: ex.querySelector('.export-strip').classList.contains('all-on') }; }")
        check(t, "edit all: the button in the tool bar turns it on (the panel says 'All photos · 01–04' and the thumbnails are outlined)", gs["on"] and gs["title"] == "All photos" and gs["cur"] == "01–04" and gs["strip"], gs)
        # Em laranja, a área que todas as fotos cobrem juntas (até onde dá para mexer em todas; pedido do dono, 2026-12-09)
        ga = t.js("() => { const g = document.querySelector('#exportSettings .align-global-area'), p = g && g.querySelector('polygon'), f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); if (!p || getComputedStyle(g).display === 'none') return null; const b = p.getBoundingClientRect(); return [p.getAttribute('points').split(' ').length, b.left <= f.left + 1 && b.right >= f.right - 1 && b.top <= f.top + 1 && b.bottom >= f.bottom - 1]; }")
        check(t, "edit all: the area every photo covers shows in orange, around the canvas", bool(ga) and ga[0] >= 3 and ga[1], ga)
        # Protótipo A (dono, 2026-12-10): as alças vão para o retângulo em volta da área laranja, em laranja
        gb = t.js("() => { const b = document.querySelector('#exportSettings .align-box'), p = document.querySelector('#exportSettings .align-global-area polygon').getBoundingClientRect(), r = b.getBoundingClientRect(); return [b.classList.contains('global-box'), Math.abs(r.left - p.left) < 2 && Math.abs(r.right - p.right) < 2 && Math.abs(r.top - p.top) < 2 && Math.abs(r.bottom - p.bottom) < 2, getComputedStyle(b.querySelector('.align-handle')).borderTopColor]; }")
        check(t, "edit all: the handles and the rotate stem sit on the box around the orange area, in orange", gb[0] and gb[1] and gb[2] != "rgb(0, 255, 65)", gb)
        ak = t.js("() => { const l = document.querySelector('#exportSettings .align-anchor-mark .ank-line'); return l ? getComputedStyle(l).stroke : ''; }")
        check(t, "edit all: the anchor on the photo is orange too", ak and ak != "rgb(0, 255, 65)", ak)
        # Arrastando, a área laranja só anda junto: a mesma forma (pedido do dono, 2026-12-10)
        shape = lambda: t.js("() => { const pts = document.querySelector('#exportSettings .align-global-area polygon').getAttribute('points').trim().split(/\\s+/).map((q) => q.split(',').map(Number)); const x0 = pts[0][0], y0 = pts[0][1]; return pts.map(([x, y]) => [Math.round(x - x0), Math.round(y - y0)]); }")
        sb = t.page.locator("#exportSettings .align-stage").bounding_box()
        t.js("() => document.activeElement && document.activeElement.blur()"); t.page.keyboard.press("m"); time.sleep(0.2)
        sh0 = shape(); mx0, my0 = sb["x"] + sb["width"] / 2 + 10, sb["y"] + sb["height"] / 2 + 10
        t.page.mouse.move(mx0, my0); t.page.mouse.down(); shs = []
        for k in range(1, 6): t.page.mouse.move(mx0 + k * 4, my0 + k * 2); time.sleep(0.1); shs.append(shape())
        t.page.mouse.up(); time.sleep(0.3)
        check(t, "edit all: while dragging, the orange area keeps its shape (it only moves along)", all(x == sh0 for x in shs), (sh0, shs[-1]))
        t.page.keyboard.press("Control+z"); time.sleep(0.4); t.page.keyboard.press("v"); time.sleep(0.2)
        # Girando, o retângulo das alças gira junto (pedido do dono, 2026-12-10)
        r0 = float(t.js("() => document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[3].value"))
        # (afasta o zoom: a haste ficava embaixo da barra de play)
        t.page.mouse.move(sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2)
        for _ in range(3): t.page.mouse.wheel(0, 120); time.sleep(0.12)
        time.sleep(0.4)
        rh = t.js("() => { const r = document.querySelector('#exportSettings .align-box .align-rot-handle').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }")
        t.page.mouse.move(rh[0], rh[1]); t.page.mouse.down()
        for k in range(1, 6): t.page.mouse.move(rh[0] + k * 8, rh[1] + k * 1); time.sleep(0.08)
        mid = t.js("() => document.querySelector('#exportSettings .align-box').style.transform")
        t.page.mouse.up(); time.sleep(0.4)
        r1 = float(t.js("() => document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[3].value"))
        bt = t.js("() => document.querySelector('#exportSettings .align-box').style.transform")
        import re as _re
        deg = float(_re.search(r"rotate\(([-0-9.e]+)deg\)", bt).group(1)) if "rotate(" in bt else 0
        check(t, "edit all: turning, the box of the handles turns with the photos", abs(r1 - r0) > 0.5 and abs(deg - (r1 - r0)) < 0.2 and "rotate(" in mid, (r0, r1, bt, mid))
        t.page.keyboard.press("Control+z"); time.sleep(0.4); t.page.keyboard.press("Control+0"); time.sleep(0.3)
        t.shot("align-global-area")
        # Shift também na edição global: o lado oposto da foto atual fica parado e todas crescem a partir dele (2026-12-09)
        hp = lambda h: t.js("(h) => { const e = document.querySelector('#exportSettings .align-handle-' + h); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, getComputedStyle(e).display]; }", h)
        t.page.keyboard.down("Shift"); time.sleep(0.2)
        gleft = lambda: t.js("() => Math.round(document.querySelector('#exportSettings .align-global-area polygon').getBoundingClientRect().left * 10) / 10")
        gr, gl = hp("r"), gleft()
        gsz0 = t.js("() => document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[2].value")
        t.page.mouse.move(gr[0], gr[1]); t.page.mouse.down()
        for k in range(1, 7): t.page.mouse.move(gr[0] + k * 5, gr[1]); time.sleep(0.02)
        # (a âncora vai para o canvas: o meio do lado esquerdo dele; pedido do dono, 2026-12-10)
        anc = t.js("() => { const m = document.querySelector('#exportSettings .align-anchor-mark').getBoundingClientRect(), f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [Math.round(m.left - f.left), Math.round(m.top - (f.top + f.height / 2))]; }")
        t.page.mouse.up(); time.sleep(0.4)
        gl2 = gleft(); gsz1 = t.js("() => document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[2].value")
        t.page.keyboard.up("Shift"); time.sleep(0.2)
        check(t, "edit all + Shift: the side handles show; the right handle grows every photo, from an anchor on the left side of the canvas", gr[2] != "none" and float(gsz1) > float(gsz0) + 0.3 and abs(anc[0]) <= 3 and abs(anc[1]) <= 3, (gr, gsz0, gsz1, anc))
        t.page.keyboard.press("Control+z"); time.sleep(0.6)
        # Reduzir na edição global depois de encostar no limite: as fotos vão para baixo e para a esquerda até a área
        # encostar no canto de cima à direita do canvas; com o Shift, a alça de baixo à esquerda ainda reduz, porque a
        # âncora fica nesse canto (bug do dono, 2026-12-10: travava com espaço sobrando)
        gbefore = nums()
        gsize = lambda: float(t.js("() => document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[2].value"))
        t.js("() => { const i = document.querySelectorAll('#exportSettings .align-panel .align-ctl input')[2]; i.value = '130'; i.dispatchEvent(new Event('change', { bubbles: true })); }"); time.sleep(0.5)
        fb = t.js("() => { const f = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [f.left + f.width / 2, f.top + f.height / 2]; }")
        t.page.mouse.move(fb[0], fb[1]); t.page.mouse.down()
        for k in range(1, 13): t.page.mouse.move(fb[0] - k * 40, fb[1] + k * 40); time.sleep(0.02)
        t.page.mouse.up(); time.sleep(0.4)
        gs0 = gsize()
        t.page.keyboard.down("Shift"); time.sleep(0.2)
        gbl = hp("bl")
        t.page.mouse.move(gbl[0], gbl[1]); t.page.mouse.down()
        for k in range(1, 9): t.page.mouse.move(gbl[0] + k * 6, gbl[1] - k * 4); time.sleep(0.02)
        t.page.mouse.up(); time.sleep(0.4)
        t.page.keyboard.up("Shift"); time.sleep(0.2)
        gs1 = gsize()
        check(t, "edit all + Shift: after the photos reach the top right limit, the bottom left handle still makes them smaller", gs0 > 110 and gs1 < gs0 - 1, (gs0, gs1))
        for _ in range(4):
            if nums() == gbefore: break
            t.page.keyboard.press("Control+z"); time.sleep(0.5)
        # Only current: a foto atual a 100% e as referências escondidas; Q liga e desliga
        t.page.keyboard.down("q"); time.sleep(0.3)
        so = t.js("() => { const st = document.querySelector('#exportSettings .align-stage'); const refs = [...st.querySelectorAll('.align-layer.align-ref')].filter((l) => l.style.display !== 'none'); const cur = [...st.querySelectorAll('.align-layer:not(.align-ref)')].find((l) => l.style.display !== 'none'); const sw = document.querySelector('#exportSettings .align-solo'); return [sw.getAttribute('aria-checked'), refs.every((l) => l.style.opacity === '0'), cur ? cur.style.opacity : null]; }")
        sld = t.js("() => [...document.querySelectorAll('#exportSettings .align-opacity input')].every((i) => i.disabled)")
        t.page.keyboard.up("q"); time.sleep(0.3)
        sld2 = t.js("() => [...document.querySelectorAll('#exportSettings .align-ref-me .align-opacity input')].every((i) => !i.disabled)")
        check(t, "Only current: on, every opacity slider is off (Current photo too); off, they come back", sld and sld2, (sld, sld2))
        # Q segurado: vale só enquanto está apertado
        t.page.keyboard.down("q"); time.sleep(0.6)
        hd = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        t.page.keyboard.up("q"); time.sleep(0.3)
        hu = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        check(t, "Only current: holding Q keeps it on only while the key is down", hd == "true" and hu == "false", (hd, hu))
        # Já ligado: segurar Q desliga só enquanto apertado; soltar volta a ligar (dono, 2026-12-10)
        t.js("() => document.querySelector('#exportSettings .align-solo').click()"); time.sleep(0.3)
        t.page.keyboard.press("q"); time.sleep(0.3)
        tap2 = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        pass; time.sleep(0.3)
        t.page.keyboard.down("q"); time.sleep(0.6)
        hd2 = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        t.page.keyboard.up("q"); time.sleep(0.3)
        hu2 = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        dim = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        check(t, "Only current: Q (Hold, the default): a quick press changes nothing in the end; already on, holding Q turns it off only while the key is down", tap2 == "true" and hd2 == "false" and hu2 == "true", (tap2, hd2, hu2))
        t.js("() => document.querySelector('#exportSettings .align-solo').click()"); time.sleep(0.3)
        # A bolinha de girar fica na ponta e no meio da linha, com a foto ampliada (edição de uma foto)
        rk = t.js("() => { const l = document.querySelector('#exportSettings .align-rot-line').getBoundingClientRect(), h = document.querySelector('#exportSettings .align-rot-handle').getBoundingClientRect(); return [Math.abs((l.left + l.right) / 2 - (h.left + h.right) / 2), Math.abs(h.bottom - l.top)]; }")
        check(t, "rotate stem: the knob sits on the end of the line, centred on it", rk[0] <= 1 and rk[1] <= 1.5, rk)
        so2 = t.js("() => document.querySelector('#exportSettings .align-solo').getAttribute('aria-checked')")
        check(t, "Only current (Q): the current photo at 100% and the references hidden; Q again turns it off", so == ["true", True, "1"] and so2 == "false", (so, so2))
        b.click(modifiers=["Shift"])
        time.sleep(0.8)
        g1 = nums()
        ratios = [g1[k][2] / g0[k][2] for k in range(4)] if len(g1) == 4 and len(g0) == 4 else []
        check(t, "edit all: Size + on one photo resizes the four by the same factor", len(ratios) == 4 and ratios[0] > 1.001 and max(ratios) - min(ratios) < 1e-4, (ratios, g0, g1))
        t.page.locator('#exportSettings .align-ctl', has_text="Rotate").locator("button").nth(1).click(modifiers=["Shift"])
        time.sleep(0.8)
        g2 = nums()
        drot = [round(g2[k][3] - g1[k][3], 3) for k in range(4)] if len(g2) == 4 else []
        check(t, "edit all: Rotate + turns the four by the same angle", drot == [0.5] * 4, (drot, g2))
        for _ in range(40):
            t.page.locator('#exportSettings .align-ctl', has_text="Size").locator("button").nth(0).click(modifiers=["Shift"]); time.sleep(0.03)
        time.sleep(0.8)
        g3 = nums()
        r3 = [g3[k][2] / g2[k][2] for k in range(4)] if len(g3) == 4 else []
        check(t, "edit all: shrinking past what the tightest photo allows stops all of them at the same factor", len(r3) == 4 and r3[0] < 0.999 and max(r3) - min(r3) < 1e-4, r3)
        t.js("() => document.querySelector('#exportSettings .align-all-btn').click()")  # (pelo código: a âncora pode ficar por cima do botão)
        time.sleep(0.5)
        b.click(modifiers=["Shift"])
        time.sleep(0.8)
        g4 = nums()
        check(t, "edit all: turned off, a change goes to the open photo only", len(g4) == 4 and sum(1 for k in range(4) if abs(g4[k][2] - g3[k][2]) > 1e-6) == 1 and t.js("() => !document.querySelector('#exportSettings .align-block.all-on')"), (g3, g4))
        t.button("Reset all")
        t.wait(lambda: saved() == auto_text, 8)
        time.sleep(0.6)
        # Canvas (C1, revisto em 2026-11-27): o seletor foto / canvas à direita do título do painel; no modo canvas o
        # bloco "Canvas" entra no lugar do This photo e o canvas ganha as quatro alças dos cantos; o canvas só muda
        # de tamanho, em volta do centro, nunca acima do inteiro, e vai guardado como "@canvas"
        cvs = lambda: t.js("() => { const ex = document.getElementById('exportSettings'), b = ex.querySelector('.align-block.for-canvas'); return { mode: ex.querySelector('.align-stage').dataset.canvas, canvas: !!b.offsetParent, photo: !!ex.querySelector('.align-block.for-photo').offsetParent, nums: [...b.querySelectorAll('.align-num')].map((i) => parseFloat(i.value)), size: b.querySelector('.align-cur').textContent, handles: [...ex.querySelectorAll('.align-canvas-handle')].filter((h) => h.offsetParent).length, seg: [...(ex.querySelector('.align-block.for-canvas .align-mode-seg') || ex.querySelector('.align-mode-seg')).children].map((x) => x.dataset.mode + (x.classList.contains('on') ? '*' : '')), changed: !!ex.querySelector('.align-mode-seg.canvas-changed') }; }")
        entry = lambda: [x for x in saved().split(";") if x.startswith("@canvas:")]
        seg0 = t.js("() => [...document.querySelectorAll('#exportSettings .align-block.for-photo .align-mode-btn')].map((x) => x.dataset.mode + (x.classList.contains('on') ? '*' : ''))")
        t.page.click("#exportSettings .align-block.for-photo .align-mode-btn[data-mode=canvas]")
        time.sleep(0.5)
        c0 = cvs()
        check(t, "canvas: the photo / canvas selector next to the title of This photo; 'canvas' swaps the block for Canvas and the canvas gets four handles, on the corners", seg0 == ["photo*", "canvas"] and c0["mode"] == "1" and c0["canvas"] and not c0["photo"] and c0["handles"] == 4 and c0["nums"] == [100] and c0["seg"] == ["photo", "canvas*"] and not entry() and not c0["changed"], (seg0, c0))
        w_full = int(c0["size"].split(" ")[0])
        hb2 = t.js("() => { const r = document.querySelector('#exportSettings .align-canvas-handle:last-child').getBoundingClientRect(), c = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, c.left + c.width / 2, c.top + c.height / 2]; }")
        t.page.mouse.move(hb2[0], hb2[1]); t.page.mouse.down(); t.page.mouse.move(hb2[0] - 60, hb2[1] - 34, steps=4); t.page.mouse.up()
        time.sleep(0.9)
        ch = cvs()
        mid = t.js("() => { const c = document.querySelector('#exportSettings .align-ratio').getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; }")
        check(t, "canvas: dragging a corner handle in makes the canvas smaller around its centre (the centre stays put), and the selector shows the canvas was changed", ch["nums"][0] < 99 and abs(mid[0] - hb2[2]) <= 1 and abs(mid[1] - hb2[3]) <= 1 and ch["changed"] and len(entry()) == 1 and entry()[0].startswith("@canvas:0.00,0.00,"), (ch, mid, hb2, entry()))
        ci = t.page.locator('#exportSettings .align-block.for-canvas .align-ctl', has_text="Size").locator("input")
        ci.click(); ci.fill("80"); ci.press("Enter")
        time.sleep(0.9)
        c1 = cvs()
        check(t, "canvas: Size 80 makes the canvas 80% of the full one (fewer pixels) and it is saved with the session", c1["nums"] == [80] and abs(int(c1["size"].split(" ")[0]) - round(w_full * 0.8)) <= 1 and len(entry()) == 1 and ",0.80000," in entry()[0], (c1, entry()))
        ci.click(); ci.fill("140"); ci.press("Enter")
        time.sleep(0.9)
        check(t, "canvas: the canvas never goes above 100% (no photo is enlarged)", cvs()["nums"] == [100] and not entry(), (cvs(), entry()))
        ci.click(); ci.fill("70"); ci.press("Enter")
        time.sleep(0.6)
        t.button("Fit to photos")
        time.sleep(0.9)
        check(t, "canvas: 'Fit to photos' makes it as large as the photos cover (here, the full canvas)", cvs()["nums"] == [100] and not entry(), cvs())
        # Fotos diminuídas depois de o canvas diminuir: "Reset canvas" avisa e oferece voltar tudo junto
        ci.click(); ci.fill("70"); ci.press("Enter")
        time.sleep(0.6)
        t.page.click("#exportSettings .align-block.for-canvas .align-mode-btn[data-mode=photo]")
        time.sleep(0.4)
        back_photo = cvs()
        for _ in range(30):
            t.page.locator('#exportSettings .align-block.for-photo .align-ctl', has_text="Size").locator("button").nth(0).click(modifiers=["Shift"]); time.sleep(0.03)
        time.sleep(0.8)
        t.page.click("#exportSettings .align-block.for-photo .align-mode-btn[data-mode=canvas]")
        time.sleep(0.4)
        t.button("Reset canvas")
        time.sleep(0.5)
        dlg = t.js("() => { const d = document.querySelector('.dialog-overlay:not(.hidden), #dialogOverlay:not(.hidden)'); return d ? { title: (d.querySelector('h2, .dialog-title') || {}).textContent || '', buttons: [...d.querySelectorAll('button')].map((x) => x.textContent.trim()).filter(Boolean) } : null; }")
        check(t, "canvas: back on 'photo' the photo can shrink into the smaller canvas; then 'Reset canvas' asks, with Cancel and 'Reset canvas and photos'", back_photo["photo"] and not back_photo["canvas"] and bool(dlg) and "Cancel" in dlg["buttons"] and "Reset canvas and photos" in dlg["buttons"], (back_photo, dlg))
        t.button("Cancel")
        time.sleep(0.5)
        kept = len(entry()) == 1
        t.button("Reset canvas")
        time.sleep(0.5)
        t.button("Reset canvas and photos")
        time.sleep(1.2)
        check(t, "canvas: Cancel keeps everything; 'Reset canvas and photos' brings the full canvas and the alignment of the rig back", kept and t.wait(lambda: saved() == auto_text, 8), (kept, saved()))
        t.page.click("#exportSettings .align-block.for-canvas .align-mode-btn[data-mode=photo]")
        time.sleep(0.4)
        # Espelhada conta como mexida: ganha as marcas, acende o "Back to automatic", e ele tira o espelhamento
        time.sleep(0.6)
        t.page.click("#exportSettings .flip-btn[data-flip=h]")
        time.sleep(1.0)
        m3 = marks()
        check(t, "Align photos: a flipped photo is marked as edited and marks the selector as edited", m3["sel"].endswith(" · edited") and m3["thumbs"].count("d-") == 1 and "w" not in m3["thumbs"] and m3["tag"] and m3["boxes"] == 0 and back_off() is False, (m3, back_off()))
        t.button("Reset all")
        ok = t.wait(lambda: saved() == auto_text and back_off() is True, 8)
        time.sleep(0.6)
        m4 = marks()
        check(t, "Align photos: 'Reset all' takes the flip off too", ok and "d" not in m4["thumbs"] and not m4["tag"] and "edited" not in m4["sel"], (saved(), m4))
        t.js("() => { const e = document.getElementById('alignModeSel'); e.value = 'none'; e.dispatchEvent(new Event('change', { bubbles: true })); }")
        check(t, "Align photos: 'None' removes the alignment (photos as they came out)", t.wait(lambda: saved() == "" and (t.session(s) or {}).get("alignMode") == "none", 8), saved())
        time.sleep(1.5)
        check(t, "Align photos: with 'None' it stays without alignment (not applied again by itself)", saved() == "" and sel()[0] == "none")
        t.js("() => { const e = document.getElementById('alignModeSel'); e.value = 'rig'; e.dispatchEvent(new Event('change', { bubbles: true })); }")
        check(t, "Align photos: back to 'Rig', the alignment returns", t.wait(lambda: saved() == auto_text, 8), saved())
        t.shot("align-photos-rig")
        t.close_export()
        # ---- Parte 5: aviso de alinhar de novo quando as câmeras mudam ----
        def test_shot_note():
            t.dismiss()
            t.js("() => document.getElementById('camSettingsBtn').click()")
            time.sleep(1.0)
            t.js("() => document.getElementById('csTest').click()")
            t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
            time.sleep(0.8)
            return t.js("() => { const n = document.querySelector('#csGallery .al-saved'); return [n.querySelector('.al-again-text').textContent.split(' since the alignment of ')[0], n.classList.contains('warn'), n.classList.contains('hidden'), n.querySelector('.al-again-kind').textContent + '|' + n.querySelector('.al-again-btn').textContent, n.previousElementSibling.className, n.querySelector('.al-again-text').textContent]; }")
        note = test_shot_note()
        check(t, "realign: nothing changed, so the Test shot shows no alignment text next to 'Hide photos'", note[0] == "" and not note[1] and note[2], note)
        t.button("Done")
        t.env["STILLPOINT_FAKE_FOCAL"] = "35,35,50,35"   # a terceira câmera mudou o zoom
        t.restart_app()
        note = test_shot_note()
        check(t, "realign: one camera changed its zoom: amber 'Align again · SL3_2 zoom changed'", note[:5] == ["SL3_2 zoom changed", True, False, "Align again|Align cameras", "gallery-head"] and note[5].endswith("It gets no automatic alignment until you align again; the others stay aligned."), note)
        t.shot("align-again-bar")
        t.js("() => document.querySelector('#csGallery .al-again-btn').click()"); time.sleep(0.8)
        dg = t.js("() => { const o = document.getElementById('dialogOverlay'); return [!o.classList.contains('hidden'), o.textContent.includes('This project already has an alignment'), o.textContent.includes('Zoom changed') && o.textContent.includes('SL3_2')]; }")
        check(t, "realign: 'Align cameras' in the amber bar asks the same question as the button of the main window", dg == [True, True, True], dg)
        t.button("Align cameras"); time.sleep(0.8)
        check(t, "realign: confirming opens the window that chooses Automatic or Manual", t.js("() => !document.getElementById('alModeOverlay').classList.contains('hidden')"))
        t.button("Cancel"); time.sleep(0.6)
        check(t, "realign: Cancel goes back to Camera settings with the Test shot (opened from there)", t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden') && document.getElementById('csAlign').classList.contains('hidden')"))
        # O "?" do aviso é âmbar, com folga do texto, e o x fecha o aviso (dono, 2026-12-08)
        cl = t.js("() => { const n = document.querySelector('#csGallery .al-saved'); const x = n.querySelector('.al-again-close'); const had = !!x && !n.classList.contains('hidden'); x && x.click(); return [had, n.classList.contains('hidden')]; }")
        check(t, "realign: the x of the amber bar closes it", cl == [True, True], cl)
        t.button("Done")
        time.sleep(0.4)
        s2 = t.shoot()
        t.dismiss()
        info2 = json.load(open(os.path.join(t.originals(s2), "session.json"))) if s2 else {}
        cams2 = sorted(c.get("camera") for c in (info2.get("alignment") or {}).get("cameras", []))
        check(t, "realign: the new session keeps the alignment of the cameras that did not change, and none for the one that changed",
              cams2 == ["SL3_1", "T7_1", "T7_2"], cams2)
        t.env["STILLPOINT_FAKE_FOCAL"] = "35"
        t.env["STILLPOINT_FAKE_CAMERAS"] = "5"            # entrou uma câmera
        t.restart_app()
        note = test_shot_note()
        check(t, "realign: a camera was added: amber 'Align again · 1 new camera'", note[:5] == ["1 new camera", True, False, "Align again|Align cameras", "gallery-head"] and note[5].endswith("It gets no automatic alignment until you align again; the others stay aligned."), note)
        t.button("Done")
        t.env["STILLPOINT_FAKE_CAMERAS"] = "3"            # saiu uma câmera
        t.restart_app()
        note = test_shot_note()
        check(t, "realign: a camera was removed: amber 'Align again · T7_2 not connected'", note[:5] == ["T7_2 not connected", True, False, "Align again|Align cameras", "gallery-head"] and note[5].endswith("It gets no automatic alignment until you align again; the others stay aligned."), note)
        t.shot("realign-note")
        t.button("Done")
        check(t, "align: no page errors", len(t.errors) == errors_before, t.errors[errors_before:][-3:])
    finally:
        del t.env["STILLPOINT_FAKE_PHOTOS"]
        del t.env["STILLPOINT_TEST_SAVE_FOLDER"]
        del t.env["STILLPOINT_FAKE_FOCAL"]
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.restart_app()


def scenario_guided_aim(t, name, photos):
    line("\n== 23. Guided aim: its own window, one camera at a time, with Live aim (simulated cameras)")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_FAKE_LIVE_STEP"] = "0.34"
    aim = None
    try:
        def setup():
            t.restart_app()
            t.dismiss()
            t.js("() => document.getElementById('camSettingsBtn').click()")
            time.sleep(1.0)
            t.js("() => document.getElementById('csTest').click()")
            t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
            align_open(t)  # "Align cameras" ou, com alinhamento guardado, "Align again"
            time.sleep(0.3)
            t.button("Fire")
            t.wait(lambda: t.js("() => document.querySelector('#csAlignStep1').classList.contains('on') && document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 20)
            t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        errors_before = len(t.errors)
        setup()
        check(t, "guided aim: the button is under the big photo and is on even before the three marks",
              t.js("() => { const b = document.getElementById('csAlignGuided'); return !!b && b.textContent === 'Guided aim' && !b.disabled && !!b.closest('.ma-under'); }"))
        import urllib.request
        t.js("() => document.getElementById('csAlignGuided').click()")
        titles0 = lambda: json.loads(urllib.request.urlopen("http://127.0.0.1:%d/windows" % PORT).read().decode())
        t.wait(lambda: "Stillpoint · Guided aim" in titles0(), 5)
        aim0 = t.browser.new_page(viewport={"width": 1140, "height": 760})
        aim0.goto("http://127.0.0.1:%d/w/%d/" % (PORT, titles0().index("Stillpoint · Guided aim")))
        aim0.wait_for_selector("#gaName", timeout=10000)
        nomarks = t.wait(lambda: "No marks yet" in aim0.evaluate("() => document.getElementById('gaInst').textContent") and aim0.evaluate("() => /^Camera /.test(document.getElementById('gaName').textContent)"), 8)
        check(t, "guided aim: without the marks it opens on the camera, and says 'No marks yet' in place of the instructions", nomarks, aim0.evaluate("() => [document.getElementById('gaName').textContent, document.getElementById('gaInst').textContent]"))
        aim0.close()
        setup()  # (de novo do começo: com a janela aberta, a imagem ao vivo ia ajustando as câmeras simuladas antes das próximas conferências)
        time.sleep(0.5); errors_before = len(t.errors)  # (os pedidos cortados pelo reinício não contam)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        centers = _mark_centers(os.path.join(order_dir, sess, f))
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for k in range(3):
            t.page.mouse.click(box["x"] + centers[k][0] * box["width"] + 5, box["y"] + centers[k][1] * box["height"] - 4)
            time.sleep(0.25)
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        names = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => [i.querySelector('.al-num').textContent, i.dataset.camera]).sort().map(x => x[1])")
        needs = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item.needs')].map(i => i.dataset.camera)")
        check(t, "guided aim: the simulated cameras start needing changes", len(needs) >= 3, needs)
        check(t, "guided aim: with the marks, the button is on", t.js("() => !document.getElementById('csAlignGuided').disabled"))
        check(t, "guided aim: the button ends at the right edge of the big photo, on the line of the camera name",
              t.js("() => { const b = document.getElementById('csAlignGuided').getBoundingClientRect(), p = document.querySelector('#csAlignMain .ma-row > .al-photo').getBoundingClientRect(), h = document.querySelector('#csAlignMain .ma-under h4').getBoundingClientRect(); return Math.abs(b.right - p.right) <= 1 && b.top >= p.bottom && Math.abs(b.top - h.top) < 12; }"),
              t.js("() => { const b = document.getElementById('csAlignGuided').getBoundingClientRect(), p = document.querySelector('#csAlignMain .ma-row > .al-photo').getBoundingClientRect(); return [b.right, p.right, b.top, p.bottom]; }"))
        t.shot("guided-aim-button")
        t.js("() => document.getElementById('csAlignGuided').click()")
        import urllib.request
        titles = lambda: json.loads(urllib.request.urlopen("http://127.0.0.1:%d/windows" % PORT).read().decode())
        check(t, "guided aim: it opens its own window, 'Stillpoint · Guided aim'", t.wait(lambda: "Stillpoint · Guided aim" in titles(), 5), titles())
        index = titles().index("Stillpoint · Guided aim")
        aim = t.browser.new_page(viewport={"width": 1140, "height": 760})
        aim_errors = []
        aim.on("pageerror", lambda e: aim_errors.append(str(e)))
        aim.goto("http://127.0.0.1:%d/w/%d/" % (PORT, index))
        aim.wait_for_selector("#gaName", timeout=10000)
        A = lambda expr: aim.evaluate(expr)
        first = [n for n in names if n in needs][0]
        num = lambda cam: "%02d" % (names.index(cam) + 1)
        ok = t.wait(lambda: A("() => document.getElementById('gaName').textContent") == "Camera %s · %s" % (num(first), first), 10)
        check(t, "guided aim: it starts on the first camera that needs a change, by its number and name", ok, A("() => document.getElementById('gaName').textContent"))
        ok = t.wait(lambda: A("() => /^Camera \\d of 4 · live$/.test(document.getElementById('gaInfo').textContent) && !document.getElementById('gaLiveTag').classList.contains('hidden') && (document.getElementById('gaImg').getAttribute('src') || '').startsWith('data:image/jpeg')"), 15)
        check(t, "guided aim: Live aim is on by itself: the live image, the LIVE tag and 'Camera n of 4 · live'", ok,
              A("() => [document.getElementById('gaInfo').textContent, document.getElementById('gaLiveTag').className, (document.getElementById('gaImg').getAttribute('src') || '').length]"))
        aim.screenshot(path=os.path.join(BUILD, "fail-guided-aim-window.png"))
        tabs = lambda: A("() => [...document.querySelectorAll('#gaProg button')].map(b => b.textContent + (b.classList.contains('here') ? '*' : ''))")
        check(t, "guided aim: one tab per camera with its number and state; the one on screen is filled (amber: it needs a change)",
              len(tabs()) == 4 and tabs()[names.index(first)] == num(first) + " · CHANGE*" and sum(x.endswith("*") for x in tabs()) == 1
              and A("() => { const b = document.querySelector('#gaProg button.here'); return b.classList.contains('needs') && getComputedStyle(b).borderRadius === '0px'; }"), tabs())
        check(t, "guided aim: Live aim on, Previous camera, Next camera and the note about one camera at a time",
              A("() => [...document.querySelectorAll('.ga-side button:not(.hidden)')].map(b => b.textContent).join('|')") == "● Live aim on|Fire this camera|Fire all cameras"
              and A("() => [...document.querySelectorAll('#gaUnder button')].map(b => b.textContent).join('|')") == "← Previous camera|Next camera →"
              and A("() => { const u = document.getElementById('gaUnder').getBoundingClientRect(), p = document.getElementById('gaPhoto').getBoundingClientRect(); return u.top >= p.bottom && Math.abs(u.width - p.width) < 2; }")
              and "one camera at a time" in A("() => document.querySelector('.ga-note').textContent"))
        # Os instrumentos (forma G2a): um bloco por ajuste, com o desenho; mexem com a câmera ao vivo
        inst = lambda: A("() => [...document.querySelectorAll('#gaInst .inst')].map((i) => i.dataset.k + ':' + i.className.replace('inst ', '') + ':' + i.querySelector('.inst-v').textContent + ':' + (i.querySelector('svg rect[fill]:last-of-type, svg g') || i).outerHTML.length)")
        i0 = inst()
        check(t, "guided aim: four instruments (Aim, Level, Size, Height), each with its drawing, and the text list out of sight",
              [x.split(":")[0] for x in i0] == ["aim", "level", "size", "height"] and A("() => document.querySelectorAll('#gaInst .inst svg').length") == 4
              and A("() => { const r = document.getElementById('gaLines').getBoundingClientRect(); return r.width <= 1 && r.height <= 1; }"), i0)
        moved = t.wait(lambda: A("() => document.getElementById('gaInst').innerHTML") != A("() => window.__inst0 || (window.__inst0 = document.getElementById('gaInst').innerHTML)"), 8)
        check(t, "guided aim: with Live aim the instruments change as the camera moves", moved, (i0, inst()))
        check(t, "guided aim: the options bar is the one of the Live window (Display, Always on top, Close)",
              A("() => [...document.querySelectorAll('#gaTools .segmented button')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '')).join('|')") == "Window*|Full screen"
              and A("() => document.getElementById('gaClose').textContent") == "CloseEsc" and A("() => !!document.getElementById('gaOnTop')"))
        check(t, "guided aim: the main window follows (the same camera is chosen there)", t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera") == first)
        # A câmera simulada vai sendo acertada sozinha: as instruções mudam e a janela passa para a próxima
        second = [n for n in names if n in needs and n != first][0]
        ok = t.wait(lambda: A("() => document.getElementById('gaName').textContent") == "Camera %s · %s" % (num(second), second), 40)
        check(t, "guided aim: when the camera is right, it goes to the next one that needs a change by itself", ok, A("() => [document.getElementById('gaName').textContent, [...document.querySelectorAll('#gaLines li')].map(l => l.className + ':' + l.textContent)]"))
        check(t, "guided aim: the tab of the camera that became right says READY", tabs()[names.index(first)] == num(first) + " · READY", tabs())
        check(t, "guided aim: in the main window that camera shows Ready",
              t.wait(lambda: t.js("(c) => { const i = [...document.querySelectorAll('#csAlignMain .ma-item')].find(x => x.dataset.camera === c); return !!i && i.classList.contains('ready'); }", first), 5))
        check(t, "guided aim: after moving a camera with Live aim, 'Review alignment' asks to fire again",
              t.js("() => { const b = [...document.querySelectorAll('#csAlignFoot button')].find(x => x.textContent === 'Review alignment'); return b.disabled && /Fire again/.test(b.title); }"))
        # Live aim off: a foto parada, sem a etiqueta LIVE
        aim.click("#gaLive")
        ok = t.wait(lambda: A("() => document.getElementById('gaLive').textContent === 'Live aim off' && document.getElementById('gaLiveTag').classList.contains('hidden') && /^Camera \\d of 4$/.test(document.getElementById('gaInfo').textContent)"), 5)
        fire = A("() => { const f = document.getElementById('gaFire'); return [f.classList.contains('hidden'), f.textContent, f.disabled]; }")
        check(t, "guided aim: 'Fire this camera' is in the window (with Live aim on or off)", fire == [False, "Fire this camera", False], fire)
        check(t, "guided aim: 'Fire all cameras' is in the window too, next to it", A("() => { const f = document.getElementById('gaFireAll'); return [f.textContent, f.disabled, f.offsetParent !== null]; }") == ["Fire all cameras", False, True])
        check(t, "guided aim: clicking 'Live aim on' turns it off (no LIVE tag, the last photo)", ok, A("() => [document.getElementById('gaLive').textContent, document.getElementById('gaInfo').textContent]"))
        cur = A("() => document.getElementById('gaName').textContent")
        time.sleep(2.0)
        check(t, "guided aim: with Live aim off the camera does not change by itself", A("() => document.getElementById('gaName').textContent") == cur)
        # Fire again na janela: uma foto nova só da câmera da tela; as fotos das outras ficam as mesmas
        fire_cam = cur.split(" · ")[1]
        od = os.path.join(t.data, "Order photos")
        files = lambda: {d: sorted((f, os.path.getmtime(os.path.join(od, d, f))) for f in os.listdir(os.path.join(od, d)) if "_IMG_" in f) for d in os.listdir(od) if not d.startswith(".")}
        f0 = files()
        t.js("() => { window.__mainFlash = 0; new MutationObserver(() => { if (!document.getElementById('flash').classList.contains('hidden')) window.__mainFlash++; }).observe(document.getElementById('flash'), { attributes: true }); }")
        act0 = t.js("() => document.querySelectorAll('.log-list li').length")
        aim.evaluate("() => { window.__aimFlash = 0; new MutationObserver(() => { if (!document.getElementById('gaFlash').classList.contains('hidden')) window.__aimFlash++; }).observe(document.getElementById('gaFlash'), { attributes: true }); }")
        aim.click("#gaFire")
        took = t.wait(lambda: A("() => document.getElementById('gaFire').textContent") != "Fire this camera", 5)
        back = t.wait(lambda: A("() => document.getElementById('gaFire').textContent") == "Fire this camera" and t.js("() => !document.getElementById('csAlignWait')") and A("() => document.querySelectorAll('#gaInst .inst').length") >= 1, 40)
        time.sleep(0.5)
        f1 = files()
        same_others = len(f0) == 1 and list(f0) == list(f1) and all(x in list(f1.values())[0] for x in list(f0.values())[0] if ("_" + fire_cam + "_IMG_") not in x[0])
        new_one = [x for x in list(f1.values())[0] if ("_" + fire_cam + "_IMG_") in x[0]]; old_one = [x for x in list(f0.values())[0] if ("_" + fire_cam + "_IMG_") in x[0]]
        check(t, "guided aim: 'Fire again' in the window takes a new photo with this camera only (the other photos stay as they were)",
              back and same_others and len(new_one) == 1 and new_one != old_one and len(list(f1.values())[0]) == len(list(f0.values())[0]), (took, back, f0, f1))
        fl = (A("() => window.__aimFlash"), t.js("() => window.__mainFlash"), [x for x in t.js("() => [...document.querySelectorAll('.log-list li')].map((l) => l.textContent)")[act0:] if "Bullet time" in x])
        check(t, "guided aim: the flash of that shot shows in the Guided aim window, not in the main one, and the Activity says nothing about a bullet time", fl[0] >= 1 and fl[1] == 0 and fl[2] == [], fl)
        check(t, "guided aim: after it, the instruments of this camera are back and the camera on screen is the same",
              A("() => document.querySelectorAll('#gaInst .inst').length") == 4 and A("() => document.getElementById('gaName').textContent") == cur,
              (A("() => [document.getElementById('gaInst').textContent, document.getElementById('gaFire').textContent, document.getElementById('gaName').textContent]"), cur))
        # Next camera / Previous camera passam por todas, na ordem, dando a volta; a aba leva direto
        name_of = lambda cam: "Camera %s · %s" % (num(cam), cam)
        cur_cam = [n for n in names if name_of(n) == cur][0]
        nxt = names[(names.index(cur_cam) + 1) % 4]
        aim.click("#gaNext")
        ok = t.wait(lambda: A("() => document.getElementById('gaName').textContent") == name_of(nxt), 5)
        check(t, "guided aim: 'Next camera →' goes to the next camera in order", ok, A("() => document.getElementById('gaName').textContent"))
        aim.click("#gaPrev")
        aim.click("#gaPrev")
        prv = names[(names.index(cur_cam) - 1) % 4]
        ok = t.wait(lambda: A("() => document.getElementById('gaName').textContent") == name_of(prv), 5)
        # (a câmera anterior já está certa: é a primeira ou, se a janela andou mais uma câmera sozinha antes de o Live aim
        # ser desligado, a segunda. Antes o teste exigia a primeira e falhava de vez em quando, com a máquina lenta: item 6)
        check(t, "guided aim: '← Previous camera' goes back, also to a camera that is already right (and stays there)",
              ok and tabs()[names.index(prv)].rstrip("*") == num(prv) + " · READY", (A("() => document.getElementById('gaName').textContent"), prv, first, tabs()))
        aim.click("#gaProg button:nth-child(%d)" % (names.index(names[3]) + 1))
        ok = t.wait(lambda: A("() => document.getElementById('gaName').textContent") == name_of(names[3]), 5)
        check(t, "guided aim: a click on a camera's tab goes straight to that camera", ok and tabs()[3].endswith("*"), tabs())
        # Liga o Live aim de novo: as câmeras que faltam ficam boas, uma depois da outra
        aim.click("#gaLive")
        ok = t.wait(lambda: A("() => document.getElementById('gaInfo').textContent") == "All 4 cameras ready · live", 90)
        check(t, "guided aim: when every camera is right: 'All 4 cameras ready', every tab READY, and the buttons stay on",
              ok and all("READY" in x for x in tabs()) and A("() => !document.getElementById('gaNext').disabled && !document.getElementById('gaPrev').disabled"), (A("() => document.getElementById('gaInfo').textContent"), tabs()))
        shown = A("() => document.getElementById('gaName').textContent")
        aim.click("#gaNext")
        after = t.wait(lambda: A("() => document.getElementById('gaName').textContent") != shown, 5) and A("() => document.getElementById('gaName').textContent")
        time.sleep(2.5)
        check(t, "guided aim: at the end 'Next camera →' still goes through the cameras, and a camera that is right is not left by itself",
              bool(after) and A("() => document.getElementById('gaName').textContent") == after, after)
        aim.screenshot(path=os.path.join(BUILD, "fail-guided-aim-end.png"))
        # Fire again: as fotos novas saem com as câmeras já acertadas; sem mexer depois, dá para rever o alinhamento
        # (2026-12-18: pelo Fire all cameras da própria janela, que mostra o andamento em cima da foto grande)
        aim.click("#gaFireAll")
        gw = t.wait(lambda: A("() => { const w = document.getElementById('gaWait'); return !w.classList.contains('hidden') && /Taking|Receiving|Finding/i.test(document.getElementById('gaWaitTitle').textContent); }"), 10, 0.03)
        check(t, "guided aim: 'Fire all cameras' takes a photo with every camera and shows the progress over the big photo", gw, A("() => document.getElementById('gaWait').className + ' ' + document.getElementById('gaWaitTitle').textContent"))
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready').length === 4 && !/Finding|Taking/.test(document.querySelector('#csAlign').textContent)"), 60)
        check(t, "guided aim: after 'Fire again' the cameras fixed with Live aim show Ready in the photos too", ok,
              t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => i.dataset.camera + ':' + i.className)"))
        check(t, "guided aim: the progress goes away when the photos are in", t.wait(lambda: A("() => document.getElementById('gaWait').classList.contains('hidden')"), 10))
        time.sleep(1.5)
        check(t, "guided aim: with new photos and no camera moved since, 'Review alignment' is on again",
              t.js("() => ![...document.querySelectorAll('#csAlignFoot button')].find(x => x.textContent === 'Review alignment').disabled"))
        # Display: tela cheia (um monitor só: direto) e de volta
        aim.mouse.move(300, 300)
        aim.mouse.move(320, 320)
        check(t, "guided aim: moving the mouse shows the options bar", t.wait(lambda: A("() => document.getElementById('aim').classList.contains('tools-visible')"), 3))
        aim.click("#gaTools [data-display=full]")
        check(t, "guided aim: 'Full screen' makes everything bigger and hides 'Always on top'",
              t.wait(lambda: A("() => document.getElementById('aim').classList.contains('full') && document.getElementById('gaOnTopLabel').classList.contains('hidden')"), 3))
        aim.screenshot(path=os.path.join(BUILD, "fail-guided-aim-full.png"))
        saved = open(os.path.join(t.data, "settings.txt")).read()
        check(t, "guided aim: the display choice is saved for next time", 'aim={"display":"full"' in saved, [l for l in saved.splitlines() if l.startswith("aim=")])
        aim.keyboard.press("Escape")
        check(t, "guided aim: Esc leaves the full screen first", t.wait(lambda: A("() => !document.getElementById('aim').classList.contains('full')"), 3))
        aim.keyboard.press("Escape")
        check(t, "guided aim: Esc again closes the window; the main window keeps working",
              t.wait(lambda: t.js("() => !document.getElementById('csAlignGuided').disabled"), 3))
        time.sleep(0.6)
        aim.evaluate("() => { window.__frames = 0; const old = window.onCoreEvent; window.onCoreEvent = (e) => { if (e.type === 'aimFrame') window.__frames++; old(e); }; }")
        time.sleep(1.5)
        check(t, "guided aim: closing the window stops the live image", A("() => window.__frames") == 0, A("() => window.__frames"))
        # Abre de novo e sai do Align cameras: a janela fecha junto
        t.js("() => document.getElementById('csAlignGuided').click()")
        check(t, "guided aim: the button opens the window again", t.wait(lambda: A("() => /^Camera \\d\\d · /.test(document.getElementById('gaName').textContent)"), 5))
        t.button("Cancel")
        time.sleep(0.8)
        A("() => { window.__frames = 0; }")
        time.sleep(1.2)
        check(t, "guided aim: leaving Align cameras closes it (no live image running)", A("() => window.__frames") == 0 and t.js("() => document.getElementById('csAlign').classList.contains('hidden')"))
        check(t, "guided aim: no page error in the two windows", len(t.errors) == errors_before and not aim_errors, (t.errors[errors_before:], aim_errors))
    finally:
        if aim:
            aim.close()
        for k in ("STILLPOINT_FAKE_PHOTOS", "STILLPOINT_FAKE_LIVE_STEP"):
            t.env.pop(k, None)
        t.restart_app()


def scenario_live_many(t, name, photos):
    line("\n== 24. Live window with many cameras: dots that fit, numbers outside every 10")
    import urllib.request
    t.dismiss()
    live = None
    try:
        for count, want in (("200", "tiny"), ("8", "plain")):
            t.env["STILLPOINT_FAKE_CAMERAS"] = count
            t.restart_app()
            time.sleep(3)
            t.dismiss()
            if want == "plain":
                # O projeto ficou com 200 câmeras e agora há 8: o aviso resume em vez de listar as 192
                said = lambda: t.js("() => [...document.querySelectorAll('li')].map((l) => l.textContent).filter((x) => /rig is not the one/.test(x)).pop() || ''")
                t.wait(lambda: bool(said()), 12)
                check(t, "rig notice with many cameras missing: the count and the first three, not the whole list", "192 cameras not connected (" in said() and " and 189 more)" in said() and len(said()) < 200, said()[:300])
                lines = t.js("() => [...document.querySelectorAll('.log-list li')].filter((l) => /rig is not the one/.test(l.textContent)).map((l) => l.className)")
                check(t, "rig notice: one line in the Activity, amber (not two, one of them red)", lines == ["warn"], lines)
            t.js("() => document.getElementById('liveBtn').click()")
            titles = lambda: json.loads(urllib.request.urlopen("http://127.0.0.1:%d/windows" % PORT).read().decode())
            t.wait(lambda: any(x and "Live" in x for x in titles()), 5)
            idx = [i for i, x in enumerate(titles()) if x and "Live" in x][0]
            live = t.browser.new_page(viewport={"width": 1200, "height": 700})
            errs = []
            live.on("pageerror", lambda e: errs.append(str(e)))
            live.goto("http://127.0.0.1:%d/w/%d/" % (PORT, idx))
            t.wait(lambda: live.evaluate("() => document.querySelectorAll('.live-cam').length") == int(count), 6)
            for lay in ("arc", "circle", "line"):
                live.evaluate("(l) => document.querySelector('[data-layout=\"' + l + '\"]').click()", lay)
                time.sleep(0.3)
                d = live.evaluate("""() => { const r = document.querySelector('.live-rig'), ns = [...r.querySelectorAll('.live-cam')], b = ns.map((n) => n.getBoundingClientRect());
                    let gap = 1e9; for (let i = 1; i < b.length; ++i) gap = Math.min(gap, Math.hypot(b[i].x - b[i - 1].x, b[i].y - b[i - 1].y));
                    const box = r.getBoundingClientRect();
                    return { cls: r.className, size: b[0].width, gap, tens: [...r.querySelectorAll('.live-ten')].map((e) => e.textContent), num: getComputedStyle(ns[0].firstChild).display,
                      inside: b.every((q) => q.left >= box.left - 1 && q.right <= box.right + 1) }; }""")
                if want == "tiny":
                    check(t, "live, %s cameras, %s: one dot per camera, none over another, inside the window" % (count, lay), "tiny" in d["cls"] and d["size"] >= 4 and d["gap"] >= d["size"] and d["inside"] and d["num"] == "none", d)
                    check(t, "live, %s cameras, %s: numbers outside, the first and every 10" % (count, lay), d["tens"][:3] == ["1", "10", "20"] and len(d["tens"]) >= 20, d["tens"])
                else:
                    check(t, "live, %s cameras, %s: as before (numbered circles, no outside numbers)" % (count, lay), "many" not in d["cls"] and d["size"] >= 30 and not d["tens"] and d["num"] != "none", d)
            if want == "tiny":
                d = live.evaluate("""() => { const n = document.querySelectorAll('.live-cam')[120]; n.classList.add('cur'); const b = n.getBoundingClientRect(); const r = [b.width, getComputedStyle(n.firstChild).display, n.firstChild.textContent]; n.classList.remove('cur'); return r; }""")
                check(t, "live, 200 cameras: only the firing camera grows and shows its number", d[0] >= 27 and d[1] != "none" and d[2] == "121", d)
            if want == "tiny":
                # Timeline da janela principal, a fileira de miniaturas e a barra do disparo com muitas câmeras
                mode = lambda name: t.js("(n) => [...document.querySelectorAll('#timingModes button')].find((b) => b.textContent.trim().toLowerCase() === n).click()", name)
                t.js("() => { if (document.getElementById('timingAdv').classList.contains('hidden')) document.getElementById('timingToggle').click(); }")
                time.sleep(0.8)
                mode("sweep")
                time.sleep(0.8)
                t.js("() => { const i = document.querySelector('#timingFields input'); i.value = '0.05'; i.dispatchEvent(new Event('change')); }")
                time.sleep(0.8)
                d = t.js("() => { const r = document.getElementById('timingTimeline'); return { cls: r.className, dots: r.querySelectorAll('.dot').length, shots: r.querySelectorAll('.tl-shot').length, nums: [...r.querySelectorAll('.tl-num')].map((e) => e.textContent), box: [...r.querySelectorAll('.tl-num')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.right]; }) }; }")
                apart = all(d["box"][i][0] >= d["box"][i - 1][1] for i in range(1, len(d["box"])))
                check(t, "timeline, 200 cameras: a band with one thin mark per shot instead of the labels", "band" in d["cls"] and d["dots"] == 0 and d["shots"] == 200, d)
                check(t, "timeline, 200 cameras: camera numbers on top only where they fit (first and last always)", d["nums"][0] == "1" and d["nums"][-1] == "200" and 3 <= len(d["nums"]) <= 30 and apart, d)
                t.js("() => document.getElementById('shootBtn').click()")
                ok = t.wait(lambda: live.evaluate("() => document.querySelectorAll('#liveBarTicks i.done').length") >= 20, 20)
                d = live.evaluate("() => { const ts = [...document.querySelectorAll('#liveBarTicks i')], vis = ts.filter((i) => getComputedStyle(i).display !== 'none'); return { n: ts.length, crowded: document.getElementById('liveBar').className, main: ts.filter((i) => i.classList.contains('main')).map((i) => i.textContent), vis: vis.length }; }")
                check(t, "live, 200 cameras firing: the bar shows marks and numbers only for the first camera and every 10", ok and "crowded" in d["crowded"] and d["n"] == 200 and d["main"][:3] == ["1", "10", "20"] and d["main"][-1] == "200" and d["vis"] <= 22, d)
                ok = t.wait(lambda: live.evaluate("() => document.getElementById('liveFilm').classList.contains('win') && !document.getElementById('liveFilm').classList.contains('hidden')"), 60)
                time.sleep(1)
                d = live.evaluate("() => { const f = document.getElementById('liveFilm'), ds = [...f.querySelectorAll('div')]; return { n: ds.length, w: ds[0] ? ds[0].getBoundingClientRect().width : 0, cur: ds.filter((x) => x.classList.contains('cur')).length, edges: [...f.querySelectorAll('.edge')].map((e) => e.textContent.replace(/\\s+/g, ' ')), stage: document.getElementById('liveStage').getBoundingClientRect().top - f.getBoundingClientRect().bottom }; }")
                check(t, "live, 200 photos playing: only the thumbnails around the current photo, at a size one can see", ok and 3 <= d["n"] <= 9 and d["w"] >= 80 and d["cur"] == 1, d)
                check(t, "live, 200 photos playing: the first and the last number at the ends, the photo below the numbers", len(d["edges"]) == 2 and "1" in d["edges"][0] and "200" in d["edges"][1] and d["stage"] >= 20, d)
                mode("at once")
                time.sleep(0.5)
            check(t, "live, %s cameras: no page error" % count, not errs, errs)
            live.close()
            live = None
    finally:
        if live:
            live.close()
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.restart_app()


def scenario_custom_drag(t, name, photos):
    line("\n== 25. Timing › Custom: click, hold and drag over the camera numbers")
    t.dismiss()
    try:
        t.env["STILLPOINT_FAKE_CAMERAS"] = "12"
        t.restart_app()
        time.sleep(3)
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => { if (document.getElementById('timingAdv').classList.contains('hidden')) document.getElementById('timingToggle').click(); }")
        time.sleep(0.6)
        t.js("() => [...document.querySelectorAll('#timingModes button')].find((b) => b.textContent.trim().toLowerCase() === 'custom').click()")
        time.sleep(0.6)
        on = lambda step: t.js("(s) => [...document.querySelectorAll('#timingCustom .timing-step')[s].querySelectorAll('.cam-chip.on')].map((c) => Number(c.textContent))", step)
        pos = lambda step, o: t.js("([s, o]) => { const c = document.querySelectorAll('#timingCustom .timing-step')[s].querySelector('.cam-chip[data-o=\"' + o + '\"]'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }", [step, o])
        def drag(step, a, b):
            pos(step, a)
            (x0, y0), (x1, y1) = t.js("([s, a, b]) => [a, b].map((o) => { const r = document.querySelectorAll('#timingCustom .timing-step')[s].querySelector('.cam-chip[data-o=\"' + o + '\"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })", [step, a, b])
            t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")  # o aviso do rig diferente (12 câmeras) cobre os números
            t.page.mouse.move(x0, y0)
            t.page.mouse.down()
            t.page.mouse.move(x1, y1, steps=3)
            t.page.mouse.up()
            time.sleep(0.5)
        t.js("() => { while (document.querySelectorAll('#timingCustom .timing-step').length < 2) [...document.querySelectorAll('#timingCustom button')].find((b) => b.textContent.trim() === 'Add step').click(); }")
        time.sleep(0.5)
        before = on(0)
        free = [o for o in range(1, 13) if o not in before]
        a, b = free[0], free[-1]
        drag(0, a, b)
        got = on(0)
        check(t, "custom drag: dragging from an unmarked camera marks every camera on the way", all(o in got for o in range(a, b + 1)), (before, got))
        check(t, "custom drag: the cameras leave the other step", not [o for o in on(1) if a <= o <= b], on(1))
        drag(0, 3, 8)
        got = on(0)
        check(t, "custom drag: dragging from a marked camera takes them out", not [o for o in got if 3 <= o <= 8] and 2 in got and 9 in got, got)
        x, y = pos(0, 5)
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        t.page.mouse.click(x, y)
        time.sleep(0.4)
        check(t, "custom drag: a plain click still marks one camera", [o for o in on(0) if 3 <= o <= 8] == [5], on(0))
        t.js("() => { const c = document.querySelectorAll('#timingCustom .timing-step')[0].querySelector('.cam-chip[data-o=\"6\"]'); c.focus(); c.click(); }")
        time.sleep(0.4)
        check(t, "custom drag: the keyboard (Enter on a number) still works", 6 in on(0), on(0))
        # Arrastar um passo com muitas câmeras: os passos encolhem para uma linha durante o arraste
        t.env["STILLPOINT_FAKE_CAMERAS"] = "200"
        t.restart_app()
        time.sleep(3)
        t.dismiss()
        t.js("() => { if (document.getElementById('timingAdv').classList.contains('hidden')) document.getElementById('timingToggle').click(); }")
        time.sleep(0.6)
        t.js("() => [...document.querySelectorAll('#timingModes button')].find((b) => b.textContent.trim().toLowerCase() === 'custom').click()")
        time.sleep(0.6)
        t.js("() => { while (document.querySelectorAll('#timingCustom .timing-step').length < 2) [...document.querySelectorAll('#timingCustom button')].find((b) => b.textContent.trim() === 'Add step').click(); }")
        time.sleep(0.5)
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        steps = lambda: t.js("() => [...document.querySelectorAll('#timingCustom .timing-step')].map((r) => [r.querySelectorAll('.cam-chip.on').length, Math.round(r.getBoundingClientRect().height)])")
        short = steps()
        d = t.js("() => { const r = document.querySelector('#timingCustom .timing-step'); return { cells: r.querySelectorAll('.step-bar i').length, on: r.querySelectorAll('.step-bar i.on').length, chipsOn: r.querySelectorAll('.cam-chip.on').length, usedBar: document.querySelectorAll('#timingCustom .timing-step')[1].querySelectorAll('.step-bar i.used').length, nums: [...r.querySelectorAll('.step-bar-nums span')].map((e) => e.textContent), count: r.querySelector('.step-count').textContent, btn: r.querySelector('.step-grid-btn').textContent, grid: getComputedStyle(r.querySelector('.step-cams')).display }; }")
        check(t, "custom, 200 cameras: each step is a bar of the whole rig with its cameras lit, the others' dimmed, and the count", short[0][1] < 70 and d["cells"] == 200 and d["on"] == d["chipsOn"] > 0 and d["usedBar"] == d["on"] and d["nums"] == ["1", "50", "100", "150", "200"] and d["count"].lower().endswith("cameras"), (short, d))
        check(t, "custom, 200 cameras: the grid of numbers starts closed, behind the 'Grid' button", d["grid"] == "none" and d["btn"] == "▾ Grid", d)
        t.js("() => document.querySelectorAll('#timingCustom .step-grid-btn').forEach((b) => b.click())")
        time.sleep(0.1)
        half = steps()
        time.sleep(0.5)
        before = steps()
        d = t.js("() => document.querySelector('#timingCustom .step-grid-btn').textContent")
        check(t, "custom, 200 cameras: 'Grid' opens every number, with an animation, and turns into 'Hide grid'", before[0][1] > 300 and short[0][1] < half[0][1] < before[0][1] and d == "▴ Hide grid", (short, half, before))
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        x, y = t.js("() => { const r = document.querySelector('#timingCustom .timing-step'), n = r.querySelector('.step-n'); n.scrollIntoView({ block: 'center' }); const b = n.getBoundingClientRect(); return [b.x + 8, b.y + b.height / 2]; }")
        t.page.mouse.move(x, y)
        t.page.mouse.down()
        t.page.mouse.move(x, y + 12, steps=2)
        time.sleep(0.3)
        mid = t.js("() => ({ rows: [...document.querySelectorAll('#timingCustom .timing-step')].map((r) => Math.round(r.getBoundingClientRect().height)), sum: [...document.querySelectorAll('#timingCustom .step-sum')].map((e) => e.textContent), y: (() => { const b = document.querySelector('#timingCustom .timing-step.dragging').getBoundingClientRect(); return [b.top, b.bottom]; })() })")
        time.sleep(0.4)
        mid = t.js("() => ({ rows: [...document.querySelectorAll('#timingCustom .timing-step')].map((r) => Math.round(r.getBoundingClientRect().height)), sum: [...document.querySelectorAll('#timingCustom .step-sum')].map((e) => e.textContent), y: (() => { const b = document.querySelector('#timingCustom .timing-step.dragging').getBoundingClientRect(); return [b.top, b.bottom]; })() })")
        check(t, "custom, 200 cameras: while a step is dragged every step shrinks to its one line with the bar", before[0][1] > 300 and max(mid["rows"]) < 70, (before, mid))
        check(t, "custom, 200 cameras: the dragged step stays under the mouse", mid["y"][0] <= y + 12 <= mid["y"][1], (mid["y"], y + 12))
        t.page.mouse.move(x, y + 150, steps=5)
        time.sleep(0.3)
        t.page.mouse.up()
        time.sleep(0.6)
        after = steps()
        check(t, "custom, 200 cameras: dropping it below the other step changes the order, and the numbers come back", [a[0] for a in after] == [b[0] for b in before][::-1] and before[0][0] != before[1][0] and after[1][1] > 300, (before, after))
        t.js("() => document.querySelector('#timingCustom .step-grid-btn').click()")
        time.sleep(0.5)
        again = steps()
        check(t, "custom, 200 cameras: 'Hide grid' closes the step again", again[0][1] < 70 and again[1][1] > 300, again)
        x0, y0, x1, y1 = t.js("() => { const r = document.querySelectorAll('#timingCustom .timing-step')[1], c = (o) => { const b = r.querySelector('.cam-chip[data-o=\"' + o + '\"]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }; r.querySelector('.cam-chip[data-o=\"150\"]').scrollIntoView({ block: 'center' }); return [...c(150), ...c(152)]; }")
        t.page.mouse.move(x0, y0); t.page.mouse.down(); t.page.mouse.move(x1, y1, steps=3); t.page.mouse.up()
        time.sleep(0.5)
        d = t.js("() => { const r = document.querySelectorAll('#timingCustom .timing-step')[1]; return [[...r.querySelectorAll('.step-bar i')].map((e, k) => e.classList.contains('on') ? k + 1 : 0).filter((n) => n >= 150 && n <= 152), r.querySelector('.step-bar').title]; }")
        check(t, "custom, 200 cameras: marking numbers on the grid lights the same cameras on the bar, and the bar says which", d[0] == [150, 151, 152] and "150–152" in d[1], d)
        check(t, "custom drag: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        t.js("() => { try { localStorage.removeItem('timing'); } catch (e) {} }")
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.restart_app()


def scenario_align_gone(t, name, photos):
    line("\n== 26. Align cameras: a camera of the rig that is not connected is shown and warned about, not hidden")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_FAKE_FIXED"] = "all"
    gone = ""
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(1.0)
        t.js("() => document.getElementById('csTest').click()")
        t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
        align_open(t)
        time.sleep(0.3)
        t.button("Fire")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 20)
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        centers = _mark_centers(os.path.join(order_dir, sess, f))
        # (depois de um cenário com 200 câmeras o aviso "The rig is not the one of this project" lista todas e cobre a foto)
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        if not box:
            line("DEBUG align_gone: " + str(t.js("() => [document.getElementById('dialogOverlay').classList.contains('hidden') ? '' : document.getElementById('dialogTitle').textContent, document.querySelector('#csAlignMain') ? document.querySelector('#csAlignMain').innerHTML.slice(0, 600) : 'no main', [...document.querySelectorAll('.toast')].map(x => x.textContent).join('|')]")))
        for k in range(3):
            t.page.mouse.click(box["x"] + centers[k][0] * box["width"], box["y"] + centers[k][1] * box["height"])
            time.sleep(0.25)
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        check(t, "align gone: the marks clicked in one photo are found in the four", ok)
        check(t, "align, evenly spaced marks: no note about uneven marks", t.js("() => !document.getElementById('csAlignUneven')"))
        check(t, "align, all connected: no camera is shown as not connected", t.js("() => document.querySelectorAll('#csAlignMain .ma-item.gone').length") == 0)
        names = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => [i.querySelector('.al-num').textContent, i.dataset.camera]).sort().map(x => x[1])")
        # (não a câmera da foto onde as marcas foram clicadas: esse caso não está coberto aqui)
        gone = [n for n in names if n != sel][-1]
        num = "%02d" % (names.index(gone) + 1)
        place = names.index(gone)
        t.js("(n) => window.fakeUnplug(n, '1')", gone)
        live = lambda: t.js("() => { const g = [...document.querySelectorAll('#csAlignMain .ma-item.gone')], b = document.getElementById('csAlignOff'), f = [...document.querySelectorAll('#csAlignFoot button')].find((x) => /^Fire/.test(x.textContent.trim())); return { gone: g.map((i) => i.dataset.camera), text: g.map((i) => i.textContent).join(' | '), n: document.querySelectorAll('#csAlignMain .ma-item').length, band: b.classList.contains('hidden') ? '' : b.querySelector('.al-again-kind').textContent + ': ' + b.querySelector('.al-again-text').textContent, note: document.getElementById('csAlignNote').textContent, warn: document.getElementById('csAlignNote').classList.contains('warn'), fireOff: f.disabled, toast: false, sel: (document.querySelector('#csAlignMain .ma-item.sel') || { dataset: {} }).dataset.camera || '' }; }")
        t.wait(lambda: live()["gone"] == [gone], 10)
        d = live()
        check(t, "align, a camera drops at step 2: at once it is greyed in the list, in place, as 'Not connected · Turn it on to reconnect'", d["gone"] == [gone] and d["n"] == 4 and "Not connected" in d["text"] and "Turn it on to reconnect" in d["text"], d)
        check(t, "align, a camera drops: an amber band at the top names it and says it comes back by itself", d["band"] == "Not connected: Camera %s (%s) turned off or disconnected. Turn it on to reconnect: it comes back by itself. Until then it is left out of the alignment." % (num, gone), d["band"])
        check(t, "align, a camera drops: the footer counts it and 'Fire again' stays on", "1 not connected" in d["note"] and not d["fireOff"], d)
        t.shot("align-camera-dropped")
        t.js("(n) => window.fakeUnplug(n, '0')", gone)
        ok = t.wait(lambda: live()["gone"] == [] and live()["band"] == "", 15)
        d = live()
        check(t, "align, the camera is turned on again: it comes back to the list by itself, with its marks, and the band goes away", ok and d["n"] == 4 and "not connected" not in d["note"] and t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length") == 4, d)
        # Todas caem: a faixa diz "No camera connected" e o Fire again fica apagado
        for n in names:
            t.js("(n) => window.fakeUnplug(n, '1')", n)
        t.wait(lambda: len(live()["gone"]) == 4, 10)
        d = live()
        check(t, "align, every camera drops: band 'No camera connected', footer 'No camera connected' in amber, 'Fire again' off",
              d["band"] == "No camera connected: All 4 cameras turned off or disconnected. Turn them on to reconnect: they come back by themselves." and d["note"] == "No camera connected" and d["warn"] and d["fireOff"], d)
        t.shot("align-no-camera")
        for n in names:
            if n != gone:
                t.js("(n) => window.fakeUnplug(n, '0')", n)
        t.wait(lambda: live()["gone"] == [gone] and not live()["fireOff"], 15)
        check(t, "align, the others come back: only the one still off stays greyed, and a connected camera is the chosen one", live()["gone"] == [gone] and live()["sel"] not in ("", gone), live())
        time.sleep(1.0)
        t.button("Fire again")
        t.wait(lambda: t.js("() => /last one it took/.test((document.querySelector('#csAlignMain .ma-item.gone') || {}).textContent || '')"), 60)
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.gone').length === 1 && document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item:not(.gone).needs').length === 3 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        d = t.js("() => { const its = [...document.querySelectorAll('#csAlignMain .ma-item')], g = its.find((i) => i.classList.contains('gone')); return g ? { pos: its.indexOf(g), n: its.length, cam: g.dataset.camera, text: g.textContent, photo: g.querySelector('.al-photo').style.backgroundImage.length > 10, foot: document.querySelector('#csAlign').textContent } : null; }")
        check(t, "align, one unplugged, after 'Fire again': it stays in the list, in its place, marked 'Not connected' with its last photo", bool(d) and d["n"] == 4 and d["pos"] == place and d["cam"] == gone and "Not connected" in d["text"] and "last one it took" in d["text"] and d["photo"], d)
        check(t, "align, one unplugged: the line under the list counts it ('1 not connected')", bool(d) and "of 3 cameras need a change · 1 not connected" in d["foot"], d and d["foot"][-200:])
        t.js("() => document.querySelector('#csAlignMain .ma-item.gone').click()")
        time.sleep(0.3)
        check(t, "align, one unplugged: clicking it does not choose it", t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera") != gone)
        t.button("Review alignment")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .export-strip li.frame').length") == 4, 10)
        d = t.js("() => { const cs = [...document.querySelectorAll('#csAlignMain .export-strip li.frame')], g = cs.find((c) => c.classList.contains('gone')), w = document.getElementById('csAlignGone'); return { pos: cs.indexOf(g), cell: g ? g.textContent : '', warn: w ? w.textContent : '', btns: [...document.querySelectorAll('#csAlign .btn-primary')].map((b) => b.textContent.trim()) }; }")
        check(t, "align, save: the unplugged camera is in the row of thumbnails, in its place, as 'Not connected' (no alignment)", d["pos"] == place and "Not connected" in d["cell"] and num in d["cell"] and t.js("() => /is not connected: no alignment/.test(document.querySelector('#csAlignMain .export-strip li.frame.gone').title)"), d)
        check(t, "align, save: the warning names the camera and says what saving does", ("1 camera of the rig is not connected: Camera " + num + ".") in d["warn"] and "the one it had is erased" in d["warn"] and "fire again" in d["warn"], d["warn"])
        check(t, "align, save: the button says 'Save without it' (the warning does not block)", "Save without it" in d["btns"] and "Save alignment" not in d["btns"], d["btns"])
        rig_ratio(t, "3:2")
        t.button("Save without it")
        t.wait(lambda: t.js("() => document.getElementById('csAlign').classList.contains('hidden')"), 10)
        time.sleep(0.5)
        logged = t.js("() => [...document.querySelectorAll('li')].map((l) => l.textContent).filter((x) => /Cameras aligned \\(/.test(x)).pop() || ''")
        check(t, "align, saved without it: the Activity says 3 cameras and which one was left without alignment", "(3 cameras)" in logged and ("Not connected, left without alignment: Camera " + num + ".") in logged, logged)
        t.js("(n) => window.fakeUnplug(n, '0')", gone)
        gone = ""
        time.sleep(1.5)
        check(t, "align gone: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        if gone:
            t.js("(n) => window.fakeUnplug(n, '0')", gone)
        t.js("() => { const c = [...document.querySelectorAll('#csAlign button')].find((b) => b.textContent.trim() === 'Cancel'); if (c && !document.getElementById('csAlign').classList.contains('hidden')) c.click(); }")
        time.sleep(0.3); t.leave_align()
        t.env.pop("STILLPOINT_FAKE_FIXED", None)
        t.restart_app()


def scenario_align_uneven(t, name, photos):
    line("\n== 27. Align cameras: marks that are not evenly spaced get an amber note (and the alignment still works)")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_FAKE_FIXED"] = "all"
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(1.0)
        t.js("() => document.getElementById('csTest').click()")
        t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
        align_open(t)
        time.sleep(0.3)
        # Your marks (passo 1): dois cartões, "Equal distances" escolhido; a pessoa diz que as marcas não são iguais
        m0 = t.js("() => [...document.querySelectorAll('.al-mode-seg:not(.al-ref-seg) button')].map((b) => b.dataset.marks + (b.classList.contains('on') ? '*' : '') + ':' + b.textContent)")
        check(t, "align, your marks: the choice window asks about the marks, with 'Equal distances' chosen", m0 == ["even*:Equal distances", "uneven:Not equal"], m0)
        # Primeiro com "Equal distances" e marcas que não estão a distâncias iguais: o programa avisa, sem trocar a conta
        stage = "equal"
        t.button("Fire")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 20)
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        c = _mark_centers(os.path.join(order_dir, sess, f))
        # A terceira "marca" é um ponto da haste abaixo da marca azul: a do meio deixa de estar no meio
        low = (c[2][0] + (c[2][0] - c[1][0]) * 0.55, c[2][1] + (c[2][1] - c[1][1]) * 0.55)
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for q in (c[0], c[1], low):
            t.page.mouse.click(box["x"] + q[0] * box["width"], box["y"] + q[1] * box["height"])
            time.sleep(0.25)
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        time.sleep(0.5)
        mm = t.js("() => { const w = document.getElementById('csAlignUneven'); return { text: w ? w.textContent + ' | ' + (w.dataset.itip || '') : '', mis: w ? w.dataset.mismatch || '' : '', inst: [...document.querySelectorAll('#csAlignInst .inst')].map((i) => i.dataset.k + ':' + i.querySelector('.inst-v').textContent) }; }")
        check(t, "align, your marks: with 'Equal distances' chosen and marks that are not, an amber note says so (and the height is still estimated: the app does not switch by itself)",
              ok and mm["mis"] == "1" and "do not look evenly spaced" in mm["text"] and "choose Not equal" in mm["text"] and not any("Not estimated" in x for x in mm["inst"]), mm)
        # Volta ao passo 1 e escolhe "Not equal": as mesmas fotos, a outra conta
        t.js("() => [...document.querySelectorAll('#csAlignFoot button')].find((b) => /Back$/.test(b.textContent.trim())).click()"); time.sleep(0.5)
        t.js("() => document.querySelector('.al-mode-seg:not(.al-ref-seg) button[data-marks=uneven]').click()"); time.sleep(0.4)
        check(t, "align, your marks: clicking 'Not equal' chooses it (and its sentence shows), and it is kept with the project", t.js("() => document.querySelector('.al-mode-seg:not(.al-ref-seg) button.on').dataset.marks") == "uneven" and t.js("() => window.alignMarks('')") == "uneven" and t.js("() => document.querySelector('.al-mode-say').textContent").startswith("The photos are matched"))
        t.button("Fire again")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 20)
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        # (as fotos novas: as marcas são achadas sozinhas, pela foto de referência de antes)
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        time.sleep(0.5)
        d = t.js("() => { const w = document.getElementById('csAlignUneven'); return { text: w ? w.textContent + ' | ' + (w.dataset.itip || '') : '', label: w ? w.textContent : '', first: w ? !!w.previousElementSibling && w.previousElementSibling.classList.contains('al-hint') && w.tagName === 'SPAN' : false, found: document.querySelectorAll('#csAlignMain .ma-item .cs-tag').length }; }")
        check(t, "align, uneven marks: a short amber label under the hint of the points in step 2; the whole explanation shows on hover",
              ok and d["first"] and d["label"] == "Marks not at equal distances" and "Marks not at equal distances" in d["text"] and "matched by the length of the pole" in d["text"] and "height of each camera is not estimated" in d["text"] and "use three marks at equal distances" in d["text"], d)
        # A explicação da etiqueta aparece na caixa padrão do app (a mesma do "?"), à direita, e não na legenda do sistema
        t.page.hover("#csAlignUneven"); time.sleep(0.4)
        hb = t.js("""() => { const w = document.getElementById('csAlignUneven'), b = document.querySelector('.itip'), cs = getComputedStyle(b), r = w.getBoundingClientRect(), q = b.getBoundingClientRect();
          return { shown: !b.classList.contains('hidden'), text: b.textContent, title: w.getAttribute('title') || '', font: cs.fontSize, pad: cs.paddingLeft, right: q.left >= r.right || q.right <= r.left, cursor: getComputedStyle(w).cursor }; }""")
        check(t, "help cursor: the uneven marks label shows its explanation in the app's own box, beside it, like the ? of the options (no system tooltip)",
              hb["shown"] and "matched by the length of the pole" in hb["text"] and hb["title"] == "" and hb["font"] == "12px" and hb["pad"] == "14px" and hb["right"] and hb["cursor"] == "help", hb)
        t.page.mouse.move(5, 5); time.sleep(0.2)
        # Padrão: um elemento com cursor de ajuda e só a legenda do sistema também usa a caixa do app
        g = t.js("""() => { const x = document.createElement('span'); x.id = 'helpProbe'; x.title = 'Probe text'; x.textContent = 'probe'; x.style.cssText = 'cursor:help;position:fixed;left:200px;top:200px;z-index:999'; document.body.appendChild(x); return true; }""")
        t.page.hover("#helpProbe"); time.sleep(0.3)
        gp = t.js("() => { const b = document.querySelector('.itip'); const r = { shown: !b.classList.contains('hidden'), text: b.textContent }; document.getElementById('helpProbe').remove(); return r; }")
        check(t, "help cursor: any element with the ? cursor and only a system tooltip also uses the app's box", gp["shown"] and gp["text"] == "Probe text", gp)
        t.page.mouse.move(5, 5); time.sleep(0.2)
        check(t, "align, uneven marks: the Height instrument says 'Not estimated'", "Not estimated" in t.js("() => (document.getElementById('csAlignInst') || {}).textContent || ''"), t.js("() => document.querySelector('#csAlignMain .ma-view') ? document.querySelector('#csAlignMain .ma-view').textContent.slice(0, 400) : document.getElementById('csAlignMain').textContent.slice(-500)"))
        lines = t.js("() => document.querySelector('#csAlignMain .in-list') ? document.querySelector('#csAlignMain .in-list').textContent : document.querySelector('#csAlignMain').textContent")
        check(t, "align, uneven marks: no instruction about the height of the camera", "igher than" not in lines and "ower than" not in lines, lines[-300:])
        can = t.js("() => { const b = [...document.querySelectorAll('#csAlign button')].find((x) => x.textContent.trim() === 'Review alignment'); return !!b && !b.disabled; }")
        check(t, "align, uneven marks: the note does not block 'Review alignment'", can)
        t.button("Review alignment")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .export-strip li.frame').length") == 4, 10)
        d = t.js("() => { const w = document.getElementById('csAlignUneven'), sv = document.querySelector('#csAlignMain .rig-outer'), foot = [...document.querySelectorAll('#csAlign button')].find((x) => x.textContent.trim() === 'Save alignment'); return { text: w ? w.textContent + ' | ' + (w.dataset.itip || '') : '', label: w ? w.textContent : '', after: !!w && !!w.closest('.rig-top') && w.nextElementSibling && w.nextElementSibling.id === 'alignKeeps', save: !!foot && !foot.disabled }; }")
        check(t, "align, uneven marks: the same label in step 3, in the top row next to Keeps, and 'Save alignment' still works", d["label"] == "Marks not at equal distances" and "matched by the length of the pole" in d["text"] and "use three marks" not in d["text"] and d["after"] and d["save"], d)
        # (o projeto já tem um alinhamento salvo em 3:2, do cenário anterior: o passo 3 começa nessa proporção)
        ru = rig_state(t)
        check(t, "align, step 3: a new alignment starts from the ratio saved with the previous one", ru["seg"] == "3:2* 4:3 16:9 1:1" and ru["save"] == "Save alignment" and "cropped to 3:2" in ru["mixed"], ru)
        check(t, "align uneven: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        t.js("() => { const c = [...document.querySelectorAll('#csAlign button')].find((b) => b.textContent.trim() === 'Cancel'); if (c && !document.getElementById('csAlign').classList.contains('hidden')) c.click(); }")
        time.sleep(0.3); t.leave_align()
        t.js("() => window.alignMarks && window.alignMarks('even')")  # (fica guardado com o projeto: os outros cenários contam com 'even')
        t.env.pop("STILLPOINT_FAKE_FIXED", None)
        t.restart_app()


def scenario_align_drag(t, name, photos):
    line("\n== 29. Align cameras: a found point can be dragged (fine-tune), taken back and put back to automatic")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_FAKE_FIXED"] = "all"
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(1.0)
        t.js("() => document.getElementById('csTest').click()")
        t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
        align_open(t)
        time.sleep(0.3)
        t.button("Fire")
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4"), 20)
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 15)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        c = _mark_centers(os.path.join(order_dir, sess, f))
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for q in c:
            t.page.mouse.click(box["x"] + q[0] * box["width"], box["y"] + q[1] * box["height"])
            time.sleep(0.25)
        ok = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4 && !/Finding/.test(document.querySelector('#csAlignMain').textContent)"), 60)
        time.sleep(0.5)
        # Os pontos da foto grande (em fração da foto) e os das miniaturas das outras câmeras
        dots = lambda: t.js("() => [...document.querySelectorAll('#csAlignMain .ma-row .al-zoom .al-dot')].map((d) => [parseFloat(d.style.left) / 100, parseFloat(d.style.top) / 100])")
        others = lambda: t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item:not(.sel) .al-dot')].map((d) => d.style.left + d.style.top).join('|')")
        side = lambda: t.js("() => { const s = document.querySelector('#csAlignMain .ma-side'); return { text: s ? s.textContent : '', tag: !!document.getElementById('csAlignAdjusted'), auto: !!document.getElementById('csAlignDotsAuto') && !document.getElementById('csAlignDotsAuto').disabled, rows: [...document.querySelectorAll('#csAlignMain .al-point')].map((r) => r.querySelector('.s').textContent + (r.querySelector('.al-point-back').disabled ? '' : '*')) }; }")
        lines = lambda: t.js("() => { const l = document.querySelector('#csAlignMain .in-list'); return l ? l.textContent : ''; }")
        d0 = dots(); o0 = others(); s0 = side(); l0 = lines()
        check(t, "align drag: with the marks found, the side of the photo says a point can be dragged (no tag yet)", ok and len(d0) == 3 and "Points" in s0["text"] and "Drag a point" in s0["text"] and not s0["tag"] and not s0["auto"] and s0["rows"] == ["Automatic"] * 3, s0)
        box = t.page.locator("#csAlignMain .ma-row .al-zoom").bounding_box()
        px = lambda m: (box["x"] + m[0] * box["width"], box["y"] + m[1] * box["height"])
        x, y = px(d0[1])
        t.page.mouse.move(x + 3, y + 2); time.sleep(0.15)
        cur = t.js("() => getComputedStyle(document.querySelector('#csAlignMain .ma-row .al-frame')).cursor")
        t.page.mouse.down(); t.page.mouse.move(x + 3 + 40, y + 2 + 10, steps=4); t.page.mouse.up(); time.sleep(0.6)
        d1 = dots(); s1 = side()
        t.shot("align-drag")
        moved = abs((d1[1][0] - d0[1][0]) * box["width"] - 40) < 1.5 and abs((d1[1][1] - d0[1][1]) * box["height"] - 10) < 1.5
        check(t, "align drag: dragging the middle point moves just that point, exactly by the drag (no snapping), with the move cursor", cur == "move" and moved and d1[0] == d0[0] and d1[2] == d0[2], (cur, d0, d1))
        check(t, "align drag: the panel says '1 by hand' and marks the middle point, with 'Back to automatic'; no new mark was started", s1["tag"] and s1["auto"] and s1["rows"] == ["Automatic", "By hand*", "Automatic"] and "1 by hand" in s1["text"] and "Click the marks" not in s1["text"] and t.js("() => [...document.querySelectorAll('#csAlignMain .ma-row .al-zoom .al-dot')].map((d) => d.classList.contains('hand'))") == [False, True, False], s1)
        check(t, "align drag: the other photos keep their points and the instructions of this camera change", others() == o0 and lines() != l0, (l0, lines()))
        can = t.js("() => { const b = [...document.querySelectorAll('#csAlign button')].find((x) => x.textContent.trim() === 'Review alignment'); return !!b && !b.disabled; }")
        check(t, "align drag: 'Review alignment' stays available", can)
        t.page.keyboard.press("ControlOrMeta+z"); time.sleep(0.5)
        d2 = dots()
        check(t, "align drag: Ctrl+Z takes the drag back (and the tag goes)", d2 == d0 and not side()["tag"], (d0, d2))
        t.page.keyboard.press("ControlOrMeta+Shift+z"); time.sleep(0.5)
        check(t, "align drag: Ctrl+Shift+Z redoes the drag", dots() == d1 and side()["tag"], (d1, dots()))
        t.page.keyboard.press("ControlOrMeta+z"); time.sleep(0.5)
        x, y = px(d0[0])
        t.page.mouse.move(x, y); t.page.mouse.down(); t.page.mouse.move(x - 25, y + 6, steps=3); t.page.mouse.up(); time.sleep(0.5)
        x, y = px(d0[2])
        t.page.mouse.move(x, y); t.page.mouse.down(); t.page.mouse.move(x + 18, y - 4, steps=3); t.page.mouse.up(); time.sleep(0.5)
        d3 = dots()
        # A volta de um ponto só (o de cima), e o Ctrl+Z dela
        t.js("() => document.querySelector('#csAlignMain .al-point-back[data-k=\"0\"]').click()"); time.sleep(0.5)
        one = dots(); r1 = side()["rows"]
        t.page.keyboard.press("ControlOrMeta+z"); time.sleep(0.5)
        check(t, "align drag: the ↺ of one point puts just that point back, and Ctrl+Z takes that back too", one[0] == d0[0] and one[2] == d3[2] and r1 == ["Automatic", "Automatic", "By hand*"] and dots() == d3, (one, r1, dots()))
        t.js("() => document.getElementById('csAlignDotsAuto').click()"); time.sleep(0.5)
        check(t, "align drag: 'Back to automatic' puts the three points back where the app found them", d3[0] != d0[0] and d3[2] != d0[2] and dots() == d0 and not side()["tag"] and lines() == l0, (d0, d3, dots()))
        # Um clique parado em cima de um ponto não começa uma marcação; um clique fora dos pontos começa
        x, y = px(d0[1])
        t.page.mouse.click(x, y); time.sleep(0.5)
        on_dot = "Click the marks" not in side()["text"]
        t.page.mouse.click(box["x"] + box["width"] * 0.15, box["y"] + box["height"] * 0.8); time.sleep(0.5)
        check(t, "align drag: a plain click on a point starts nothing; a click away from the points starts marking again, as before", on_dot and "Click the marks" in side()["text"], side())
        t.page.keyboard.press("ControlOrMeta+z"); time.sleep(0.4)
        check(t, "align drag: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        for k in ("STILLPOINT_FAKE_PHOTOS", "STILLPOINT_FAKE_FIXED"):
            t.env.pop(k, None)
        t.restart_app()


def scenario_align_entry(t, name, photos):
    line("\n== 30. Align cameras from the main window (Cameras panel), without a Test shot")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "3"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.wait(lambda: t.js("() => !document.getElementById('alignBtn').disabled"), 20)
        b = t.js("() => { const a = document.getElementById('alignBtn'), o = document.getElementById('orderBtn'); return [a.getAttribute('aria-label'), a.parentNode === o.parentNode, [...a.parentNode.querySelectorAll('button.panel-icon')].map(x => x.getAttribute('aria-label')).join(' | ')]; }")
        check(t, "align entry: the three buttons of the Cameras panel of the main window, in the order Reorder cameras, Camera settings, Align cameras", b == ["Align cameras", True, "Reorder cameras | Camera settings | Align cameras"], b)
        ic = t.js("() => ['camSettingsBtn', 'orderBtn', 'alignBtn'].map((id) => { const e = document.getElementById(id), r = e.getBoundingClientRect(); return [e.getAttribute('aria-label'), e.textContent.trim(), !!e.querySelector('svg'), Math.round(r.width), Math.round(r.height), e.title.split(':')[0]]; })")
        check(t, "cameras panel: the three buttons are icons of the same size, with the name in the tooltip and for screen readers",
              ic == [["Camera settings", "", True, 34, 34, "Camera settings"], ["Reorder cameras", "", True, 34, 34, "Reorder cameras"], ["Align cameras", "", True, 34, 34, "Align cameras"]], ic)
        # Download wait saiu do painel Bullet time: está em Settings › Advanced (e continua valendo para o disparo)
        dw = t.js("() => { const d = document.getElementById('downloadWait'); return { pane: d.closest('.settings-pane') ? d.closest('.settings-pane').dataset.pane : '', shoot: !!d.closest('.shoot-panel'), fields: [...document.querySelectorAll('.shoot-panel > .fields .field > span:first-child')].map((x) => x.textContent), label: d.closest('.settings-row').querySelector('.export-label').textContent }; }")
        check(t, "settings: 'Download wait' is in Settings › Shooting, and the Bullet time panel keeps Countdown and Sessions", dw == {"pane": "shooting", "shoot": False, "fields": ["Countdown", "Sessions"], "label": "Download wait"}, dw)
        note = t.js("() => document.getElementById('downloadWait').closest('.settings-row').querySelector('.export-note').textContent")
        check(t, "settings: the Download wait text says it is the time with no photo arriving, not the time of the whole session", "with no photo arriving" in note and "While photos keep arriving, the app keeps waiting" in note, note)
        # As fotos não chegaram a tempo: faixa âmbar com o caminho até o ajuste
        # (pede a faixa e lê na mesma hora: o aviso do rig deste teste pode entrar no lugar logo depois)
        tw = t.js("() => { window.onCoreEvent({ type: 'downloadTimeout', lost: [] }); const x = document.getElementById('toast'), b = document.getElementById('toastWaitBtn'); return { shown: !x.classList.contains('hidden'), warn: x.classList.contains('kind-warn'), kind: x.querySelector('.toast-kind-text').textContent, text: x.querySelector('.toast-text').textContent, btn: b ? b.textContent : '', close: !!x.querySelector('.toast-close') }; }")
        check(t, "download wait: when the photos do not arrive, an amber warning says so and offers 'Change Download wait'",
              tw == {"shown": True, "warn": True, "kind": "Warning", "text": "Some photos did not arrive in time. Nothing arrived for %s sec." % t.js("() => document.getElementById('downloadWait').value"), "btn": "Change Download wait", "close": True}, tw)
        t.shot("download-wait-toast")
        # (o aviso do rig deste teste pode ter entrado no lugar: pede a faixa de novo e clica na hora)
        t.js("() => { window.onCoreEvent({ type: 'downloadTimeout', lost: [] }); document.getElementById('toastWaitBtn').click(); }"); time.sleep(0.5)
        go = t.js("() => ({ open: !document.getElementById('settingsOverlay').classList.contains('hidden'), tab: (document.querySelector('#settingsTabs .export-tab.on') || document.querySelector('#settingsTabs .export-tab[aria-selected=\"true\"]') || {}).textContent || '', focus: document.activeElement && document.activeElement.id, toast: document.getElementById('toast').classList.contains('hidden'), visible: document.getElementById('downloadWait').getBoundingClientRect().width > 0 })")
        check(t, "download wait: the button opens Settings on Shooting with the Download wait field ready to type", go["open"] and go["tab"] == "Shooting" and go["focus"] == "downloadWait" and go["visible"], go)
        t.shot("settings-shooting")
        t.js("() => { const o = document.getElementById('settingsOverlay'); const b = [...o.querySelectorAll('button')].find((x) => /^(Done|Close)$/.test(x.textContent.trim())); if (b) b.click(); else o.classList.add('hidden'); }"); time.sleep(0.3)
        check(t, "download wait: Settings closes again", t.js("() => document.getElementById('settingsOverlay').classList.contains('hidden')"))
        # Com câmera caída, o aviso diz qual foi e não oferece o ajuste (não é caso de aumentar o tempo)
        t.js("() => window.onCoreEvent({ type: 'downloadTimeout', lost: ['T7_2'] })"); time.sleep(0.4)
        tl = t.js("() => { window.onCoreEvent({ type: 'downloadTimeout', lost: ['T7_2'] }); const x = document.getElementById('toast'); return [x.classList.contains('kind-warn'), /^Some photos did not arrive in time\\. Lost connection: .+\\.$/.test(x.querySelector('.toast-text').textContent), !!document.getElementById('toastWaitBtn')]; }")
        check(t, "download wait: with a camera lost, the warning names it and does not offer the setting", tl == [True, True, False], tl)
        t.js("() => document.querySelector('#toast .toast-close').click()")
        t.js("() => document.getElementById('alignBtn').click()")
        ok = t.wait(lambda: t.js("() => !document.getElementById('alModeOverlay').classList.contains('hidden') || !document.getElementById('dialogOverlay').classList.contains('hidden')"), 8)
        # (um projeto que já tem alinhamento pergunta antes; a resposta é "Align cameras")
        t.js("() => { const o = document.getElementById('dialogOverlay'); if (!o.classList.contains('hidden')) [...o.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Align cameras').click(); }")
        time.sleep(0.6)
        st = t.js("() => ({ open: !document.getElementById('alModeOverlay').classList.contains('hidden'), win: !document.getElementById('camSettingsOverlay').classList.contains('hidden'), foot: [...document.querySelectorAll('.al-mode-actions button')].map((x) => x.textContent.trim()) })")
        check(t, "align entry: it opens the choice window with no Test shot and no Camera settings, with its own Fire", ok and st["open"] and not st["win"] and st["foot"] == ["Cancel", "Fire"], st)
        cams3 = ["SL3_1", "T7_1", "SL3_2"]
        for n in cams3:
            t.js("(n) => window.fakeUnplug(n, '1')", n)
        s1 = lambda: t.js("() => { const f = [...document.querySelectorAll('.al-mode-actions button')].find((x) => x.textContent.trim() === 'Fire'), n = document.querySelector('.al-mode-note'); return ['', n ? n.textContent : null, f ? f.disabled : null]; }")
        okd = t.wait(lambda: s1() == ["", "No camera connected", True], 15)
        check(t, "align entry, choice window with every camera off: the footer says 'No camera connected' and Fire is off", okd and len(cams3) == 3, (cams3, s1()))
        for n in cams3:
            t.js("(n) => window.fakeUnplug(n, '0')", n)
        okd = t.wait(lambda: s1() == ["", "3 cameras", False], 20)
        check(t, "align entry, choice window: when the cameras come back Fire lights up again", okd, s1())
        # (atalho de teste, só com câmeras simuladas: Ctrl + Alt + número desliga e liga a câmera dessa posição)
        t.page.keyboard.press("Control+Alt+Digit2")
        okk = t.wait(lambda: s1()[1] == "2 cameras · 1 not connected", 15)
        t.page.keyboard.press("Control+Alt+Digit2")
        check(t, "simulated cameras: Ctrl+Alt+2 turns camera 02 off, and again turns it on", okk and t.wait(lambda: s1() == ["", "3 cameras", False], 15), s1())
        t.button("Cancel"); time.sleep(0.6)
        check(t, "align entry: Cancel goes back to the main window (Camera settings does not stay open)", t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')"))
        # Pelo botão: Fire, e o passo 2 chega com as fotos
        t.js("() => document.getElementById('alignBtn').click()"); time.sleep(0.8)
        t.js("() => { const o = document.getElementById('dialogOverlay'); if (!o.classList.contains('hidden')) [...o.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Align cameras').click(); }")
        time.sleep(0.5)
        t.button("Fire")
        got = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 3"), 60)
        check(t, "align entry: Fire from there takes the photos and goes to step 2", got)
        t.button("Cancel"); time.sleep(0.6)
        check(t, "align entry: Cancel at step 2 also goes back to the main window", t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')"))
        # O Test shot não tem mais o botão (um caminho só)
        t.js("() => document.getElementById('camSettingsBtn').click()"); time.sleep(1.0)
        t.js("() => document.getElementById('csTest').click()")
        t.wait(lambda: t.js("() => document.getElementById('csTestBox').classList.contains('has-photos')"), 30)
        check(t, "align entry: the Test shot has no 'Align cameras' button any more", t.js("() => !document.getElementById('csAlignBtn') && [...document.querySelectorAll('#csGallery .gallery-actions button')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.textContent.trim()).join('|') === 'Hide photos'"))
        t.js("() => document.getElementById('csDone').click()"); time.sleep(0.6)
        # Manual (dono, 2026-12-17/18): escolhe-se Manual na janela de escolha, Fire, e a tela de ajuste abre direto,
        # sem marcas e sem etapas; o que a pessoa ajusta à mão é o que fica guardado
        align_open(t)
        t.js("() => document.querySelector('.al-mode-card[data-mode=manual]').click()"); time.sleep(0.4)
        picked = t.js("() => [...document.querySelectorAll('.al-mode-card')].map((c) => c.dataset.mode + (c.classList.contains('on') ? '*' : ''))")
        t.button("Fire")
        opened = t.wait(lambda: t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden') && !!document.querySelector('#csAlignMain .align-ctl input') && document.querySelectorAll('#csAlignMain .export-strip > li').length === 3"), 60)
        time.sleep(1.5)
        mn = t.js("""() => ({ title: document.getElementById('csAlignTitle').textContent, steps: getComputedStyle(document.getElementById('csAlignStep1').parentElement).display, aim: document.querySelectorAll('#csAlignMain .ma-item').length,
            fields: [...document.querySelectorAll('#csAlignMain .align-ctl input')].slice(0, 4).map((i) => parseFloat(i.value)), foot: [...document.querySelectorAll('#csAlignFoot button')].map((b) => b.textContent),
            note: document.getElementById('csAlignNote').textContent + '|' + document.getElementById('csAlignNote').dataset.hand, back: (document.getElementById('alignBackStick') || {}).textContent, dlg: document.getElementById('alModeOverlay').classList.contains('hidden') })""")
        check(t, "align, manual: choosing Manual and Fire opens the adjusting screen directly (no marks, no Mark and aim, no steps at the top), every photo with no correction",
              picked == ["auto", "manual*"] and opened and mn["title"] == "Align cameras · manual" and mn["steps"] == "none" and mn["aim"] == 0 and mn["fields"] == [0, 0, 100, 0]
              and mn["foot"] == ["← Back", "Cancel", "Save alignment"] and mn["note"] == "|0" and mn["back"] == "Clear all adjustments" and mn["dlg"], (picked, opened, mn))
        # (2026-12-19: a tela abre sem aviso de proporção; o aviso só vem ao tentar salvar sem ela. E abre com a foto grande já carregada)
        opened = t.js("() => [(document.querySelector('.toast-text') || {}).textContent || '', !!document.querySelector('#csAlignMain .stage-loading')]")
        check(t, "align, manual: the adjusting screen opens with the big photo already loaded and with no warning about the aspect ratio", not opened[0].startswith("Mixed ratios") and not opened[1], opened)
        # ajusta a primeira foto e salva
        # (com as câmeras em formas diferentes, primeiro a proporção das sessões novas: sem ela os ajustes não valem)
        if t.js("() => !!document.querySelector('#alignNewSessions .al-ratio-row')"): rig_ratio(t, "3:2")
        time.sleep(0.6)
        t.js("() => [...document.querySelectorAll('#csAlignMain .align-ctl')].find((r) => /Move X/i.test(r.textContent)).scrollIntoView({ block: 'center' })"); time.sleep(0.4)
        rb = t.js("() => { const b = [...document.querySelectorAll('#csAlignMain .align-ctl')].find((r) => /Move X/i.test(r.textContent)).querySelectorAll('button')[1].getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }")
        for _ in range(6):
            t.page.mouse.click(rb[0], rb[1]); time.sleep(0.12)
        time.sleep(0.8)
        hand = t.js("() => document.getElementById('csAlignNote').textContent + '|' + document.getElementById('csAlignNote').dataset.hand")
        if t.js("() => !!document.querySelector('#alignNewSessions .al-ratio-row')"): rig_ratio(t, "3:2")
        time.sleep(0.4)
        t.js("() => [...document.querySelectorAll('#csAlignFoot button')].find((b) => b.textContent === 'Save alignment').click()")
        closed = t.wait(lambda: t.js("() => document.getElementById('csAlign').classList.contains('hidden') || document.getElementById('camSettingsOverlay').classList.contains('hidden')"), 15)
        time.sleep(0.8)
        info = t.js("() => window.alignInfo()")
        cams = (info or {}).get("cameras", [])
        moved = [c for c in cams if abs(c.get("dx", 0)) > 1e-6]
        check(t, "align, manual: Save alignment keeps what was done by hand (one camera moved, the others as shot, no marks in the file); the footer carries no sentence about it",
              hand == "|1" and closed and len(cams) == 3 and len(moved) == 1 and all(abs(c.get("rot", 0)) < 1e-9 and abs(c.get("scale", 1) - 1) < 1e-9 and "marks" not in c for c in cams), (hand, closed, cams))
        # 2026-12-19: a sessão tirada depois recebe o alinhamento já na janela principal, sem abrir o Export
        b4 = {x["name"] for x in t.sessions()}
        t.shoot()
        newn = lambda: next((x for x in t.sessions() if x["name"] not in b4), None)
        got = t.wait(lambda: bool(newn()) and (newn().get("align") or "") != "" and newn().get("alignMode") == "rig", 20)
        check(t, "align: a session shot after the alignment gets it in the main window, without opening Export (alignment written in the session, mode Rig)", got, {k: str(v)[:120] for k, v in (newn() or {}).items() if k in ("crop", "align", "alignMode")})
        # Etiqueta de sessão alinhada (A3, 2026-12-19): na lista, no Project window e na tela cheia; só quando está valendo
        tagl = lambda: t.js("() => [...document.querySelectorAll('#sessionList li.folder')].map((l) => (l.querySelector('.aligned-tag') || {}).textContent || '')")
        t.wait(lambda: "Aligned · Rig" in tagl(), 8)
        tl = tagl()
        tip = t.js("() => (document.querySelector('#sessionList .aligned-tag') || { dataset: {} }).dataset.itip || ''")
        above = t.js("() => { const li = document.querySelector('#sessionList li.folder'), a = li.querySelector('.aligned-tag'), m = li.querySelector('.ratio-tag'); return !a || !m ? null : a.getBoundingClientRect().top > m.getBoundingClientRect().top; }")
        check(t, "aligned session: in the list the tag sits below the name and the aspect ratio (which is amber when the cameras shot different shapes; no Mixed ratios tag)", above is not False, above)
        none = t.js("() => { const g = document.querySelector('#sessionList .aligned-tag.none'), a = document.querySelector('#sessionList .aligned-tag:not(.none)'); return g ? [g.textContent, g.querySelectorAll('svg').length, getComputedStyle(g).color !== getComputedStyle(a).color] : null; }")
        check(t, "session with no alignment: a plain 'No alignment' tag, with no icon and a weaker green than the aligned one", len(tl) < 2 or none == ["No alignment", 0, True], (tl, none))
        clip = t.js("() => { const m = document.querySelector('#sessionList .folder-meta'), full = m.textContent; m.textContent = full + ' · A very long session label that cannot fit in one line of the list'; const cs = getComputedStyle(m), r = [cs.whiteSpace, cs.textOverflow, m.scrollWidth > m.clientWidth, m.getBoundingClientRect().height < 20]; m.textContent = full; return r; }")
        check(t, "sessions list: 'n photos · label' stays in one line and ends in an ellipsis when it does not fit", clip == ["nowrap", "ellipsis", True, True], clip)
        t.js("() => document.getElementById('projectWindowBtn').click()"); time.sleep(0.8)
        tp = t.js("() => [...document.querySelectorAll('#projectOverlay .aligned-tag')].map((x) => x.textContent)")
        # 2026-12-19: a proporção também na linha do Project window; o Show fecha a janela, rola a lista até a sessão e a faz piscar
        pr = t.js("() => { const r = document.querySelector('#projectOverlay .project-row'); return [(r.querySelector('.ratio-tag') || {}).textContent || '', r.querySelector('.project-row-play').textContent]; }")
        t.js("() => document.querySelector('#projectOverlay .project-row .project-row-play').click()")
        rev = t.wait(lambda: t.js("() => document.getElementById('projectOverlay').classList.contains('hidden') && !!document.querySelector('#sessionList li.folder.reveal')"), 3, 0.05)
        edge = t.js("() => getComputedStyle(document.querySelector('#sessionList li.folder.active')).borderLeftColor")
        check(t, "project window: each row shows the aspect ratio of the session; Show closes the window and the session blinks in the Sessions list; the selected session has no lit line on its left",
              pr[0] != "" and pr[1] == "Show" and rev and edge in ("rgba(0, 0, 0, 0)", "transparent"), (pr, rev, edge))
        time.sleep(1.6)
        t.page.keyboard.press("f"); time.sleep(0.9)
        tf = t.js("() => [...document.querySelectorAll('.aligned-tag')].filter((x) => !x.closest('#sessionList') && !x.closest('#projectOverlay') && x.getBoundingClientRect().width > 0).map((x) => x.textContent)")
        t.page.keyboard.press("f"); time.sleep(0.6)
        check(t, "aligned session: the list, the Project window and the full screen show the tag 'Aligned · Rig' on the session shot with the alignment, with the explanation in the tip",
              tl[0] == "Aligned · Rig" and tp[:1] == ["Aligned · Rig"] and tf == ["Aligned · Rig"] and tip.startswith("The photos of this session are shown and exported with the camera alignment of the rig"), (tl, tp, tf, tip))
        t.js("() => document.getElementById('alignBtn').click()"); time.sleep(0.8)
        t.js("() => { const o = document.getElementById('dialogOverlay'); if (!o.classList.contains('hidden')) [...o.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Align cameras').click(); }")
        time.sleep(0.6)
        again = t.js("() => [...document.querySelectorAll('.al-mode-card')].map((c) => c.dataset.mode + (c.classList.contains('on') ? '*' : ''))")
        t.page.keyboard.press("Escape"); time.sleep(0.5)
        check(t, "align, manual: the choice is not remembered (Automatic is lit every time the window opens), and Esc closes the choice window", again == ["auto*", "manual"] and t.js("() => document.getElementById('alModeOverlay').classList.contains('hidden')"), again)
        # 2026-12-18: enquanto as fotos chegam, a janela de escolha mostra só o andamento; de volta a ela com fotos,
        # Fire again e Continue; Fire this camera no Mark and aim; atalhos W, E e G na tela de ajuste
        align_open(t)
        hov = t.js("""() => { const c = document.querySelector('.al-mode-card[data-mode=manual]'), o = document.querySelector('.al-mode-card[data-mode=auto]');
            return [getComputedStyle(c).backgroundColor !== getComputedStyle(o).backgroundColor, [...document.querySelectorAll('.al-mode-actions button')].map(b => b.textContent).join('|')]; }""")
        wt = t.js("() => { [...document.querySelectorAll('.al-mode-actions button')].find(b => b.textContent === 'Fire').click(); const o = document.getElementById('alModeOverlay'); return [!o.classList.contains('hidden'), o.querySelectorAll('.al-mode-card').length, !!o.querySelector('.al-mode-wait .al-wait'), [...o.querySelectorAll('.al-mode-actions button')].map(b => b.textContent).join('|')]; }")
        check(t, "align, choice window: the box that is not chosen looks different from the chosen one; while the photos arrive the window shows only the progress (no boxes behind it) and Cancel",
              hov == [True, "Cancel|Fire"] and wt == [True, 0, True, "Cancel"], (hov, wt))
        t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 3"), 60); time.sleep(0.8)
        one = t.js("() => { const b = document.getElementById('csAlignFireOne'); return b ? [b.textContent, b.disabled] : null; }")
        files0 = t.js("() => [...document.querySelectorAll('#csAlignMain .ma-item')].map(i => i.querySelector('img') ? i.querySelector('img').src : '')")
        t.js("() => document.getElementById('csAlignFireOne').click()")
        took = t.wait(lambda: t.js("() => { const b = document.getElementById('csAlignFireOne'); return !!b && b.textContent === 'Taking the photo…'; }"), 5, 0.05)
        again1 = t.wait(lambda: t.js("() => { const b = document.getElementById('csAlignFireOne'); return !!b && b.textContent === 'Fire this camera' && !b.disabled; }"), 30)
        check(t, "align, Mark and aim: 'Fire this camera' takes a new photo with the chosen camera only and comes back ready", one == ["Fire this camera", False] and took and again1, (one, took, again1))
        t.js("() => [...document.querySelectorAll('#csAlignFoot button')].find(b => b.textContent === '← Back').click()"); time.sleep(0.6)
        ch2 = t.js("() => [[...document.querySelectorAll('.al-mode-actions button')].map(b => b.textContent).join('|'), [...document.querySelectorAll('.al-mode-card')].map((c) => c.dataset.mode + (c.classList.contains('on') ? '*' : '')).join('|')]")
        t.js("() => document.querySelector('.al-mode-card[data-mode=manual]').click()"); time.sleep(0.3)
        t.button("Continue")
        man2 = t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-ctl input') && document.getElementById('csAlignTitle').textContent === 'Align cameras · manual' && document.querySelectorAll('#csAlignMain .export-strip > li').length === 3"), 30)
        time.sleep(1.2)
        f2 = t.js("() => [...document.querySelectorAll('#csAlignMain .align-ctl input')].slice(0, 4).map((i) => parseFloat(i.value))")
        check(t, "align, back on the choice window with photos taken: Cancel, Fire again and Continue; Continue on Manual opens the adjusting screen with the same photos, every one with no correction",
              ch2 == ["Cancel|Fire again|Continue", "auto*|manual"] and man2 and f2 == [0, 0, 100, 0], (ch2, man2, f2))
        st = lambda: t.js("() => { const s = document.querySelector('#csAlignMain .align-stage'); return [!s.querySelector('.align-cross').classList.contains('hidden'), !s.classList.contains('clean'), document.querySelector('.align-all-btn').classList.contains('on')]; }")
        k0 = st(); t.page.mouse.move(700, 400)
        seq = []
        for key in ("w", "e", "g"):
            t.page.keyboard.press(key); time.sleep(0.25); seq.append(st())
        for key in ("w", "e", "g"):
            t.page.keyboard.press(key); time.sleep(0.25)
        check(t, "align, adjusting screen: W turns the Center cross on and off, E the handles and what is outside the canvas, G the edit of all photos",
              seq == [[not k0[0], k0[1], k0[2]], [not k0[0], not k0[1], k0[2]], [not k0[0], not k0[1], not k0[2]]] and st() == k0, (k0, seq, st()))
        # Guias de tamanho (T1, 2026-12-19): botão de três estados e atalho D; a linha arrastada fica onde foi posta
        t.js("() => { try { const p = JSON.parse(localStorage.getItem('stillpoint.alignPrefs') || '{}'); delete p.sizeGuide; delete p.sizeGuidePos; localStorage.setItem('stillpoint.alignPrefs', JSON.stringify(p)); } catch (e) {} }")
        sg = lambda: t.js("() => { const b = document.querySelector('#csAlignMain .align-guide[data-guide=size]'); return [b.dataset.state, b.classList.contains('on'), [...document.querySelectorAll('#alignSizeGuides .align-sg-line')].map((l) => l.dataset.side).join('')]; }")
        s0 = sg()
        t.js("() => document.querySelector('#csAlignMain .align-guide[data-guide=size]').click()"); time.sleep(0.3); s1 = sg()
        t.page.mouse.move(700, 400); t.page.keyboard.press("d"); time.sleep(0.3); s2 = sg()
        t.page.keyboard.press("d"); time.sleep(0.3); s3 = sg()
        t.page.keyboard.press("d"); time.sleep(0.3)
        # B0 (2026-12-19): os três interruptores são três botões separados, numa coluna só, e a barra é compacta
        bar = t.js("() => { const b = document.querySelector('#csAlignMain .align-tools'); return [[...b.querySelectorAll('.align-guide')].map((x) => x.dataset.guide), b.querySelector('.align-tool').offsetWidth, getComputedStyle(b).gridTemplateColumns.split(' ').length, !!document.getElementById('alignViewBtn')]; }")
        check(t, "align, adjusting screen: Center cross, Handles and Size guides are three separate buttons in one compact column (30 px buttons)", bar == [["cross", "edges", "size"], 30, 1, False], bar)
        hb = t.page.locator("#alignSizeGuides .align-sg-line[data-side=t] .align-sg-handle").bounding_box()
        top0 = t.js("() => document.querySelector('#alignSizeGuides .align-sg-line[data-side=t]').getBoundingClientRect().top")
        t.page.mouse.move(hb["x"] + 5, hb["y"] + 5); t.page.mouse.down(); t.page.mouse.move(hb["x"] + 5, hb["y"] + 45, steps=4); time.sleep(0.4)
        tagdrag = t.js("() => getComputedStyle(document.querySelector('#alignSizeGuides .align-sg-line[data-side=t] .align-sg-tag')).opacity")
        t.page.mouse.up(); time.sleep(0.4)
        top1 = t.js("() => document.querySelector('#alignSizeGuides .align-sg-line[data-side=t]').getBoundingClientRect().top")
        f1 = t.js("() => [...document.querySelectorAll('#csAlignMain .align-ctl input')].slice(0, 4).map((i) => parseFloat(i.value))")
        t.page.keyboard.press("ArrowRight"); time.sleep(1.0)
        top2 = t.js("() => { const l = document.querySelector('#alignSizeGuides .align-sg-line[data-side=t]'); return l ? l.getBoundingClientRect().top : null; }")
        t.page.keyboard.press("ArrowLeft"); time.sleep(0.6)
        check(t, "align, adjusting screen: the size guides button has three states in this order (two horizontal lines; two horizontal and two vertical; nothing), D does the same; a line dragged by its square stays where it was put on the next photo, its label hides while the mouse moves (also while it is dragged), and dragging it does not move the photo",
              s0 == ["0", False, ""] and s1 == ["1", True, "tb"] and s2 == ["2", True, "tblr"] and s3 == ["0", False, ""] and tagdrag == "0" and abs((top1 - top0) - 40) <= 2 and top2 is not None and abs(top2 - top1) <= 1.5 and f1 == [0, 0, 100, 0], (s0, s1, s2, s3, top0, top1, top2, f1))
        t.page.keyboard.press("d"); time.sleep(0.2); t.page.keyboard.press("d"); time.sleep(0.2)
        t.js("() => { try { const p = JSON.parse(localStorage.getItem('stillpoint.alignPrefs') || '{}'); delete p.sizeGuide; delete p.sizeGuidePos; p.cross = true; p.edges = true; localStorage.setItem('stillpoint.alignPrefs', JSON.stringify(p)); } catch (e) {} }")
        t.js("() => [...document.querySelectorAll('#csAlignFoot button')].find(b => b.textContent === 'Cancel').click()"); time.sleep(0.5)
        t.js("() => { const o = document.getElementById('dialogOverlay'); if (!o.classList.contains('hidden')) { const b = [...o.querySelectorAll('button')].pop(); b.click(); } }"); time.sleep(0.5)
        check(t, "align entry: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        t.env.pop("STILLPOINT_FAKE_PHOTOS", None)
        t.restart_app()


def scenario_align_tools(t, name, photos):
    line("\n== 28. Export › Align photos: the tool bar inside the big photo, the center cross and the guides")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        t.js("() => { try { localStorage.removeItem('stillpoint.alignPrefs'); } catch (e) {} }")
        t.js("() => document.getElementById('shootBtn').click()")
        t.wait(lambda: t.js("() => !document.getElementById('shootBtn').disabled && !document.getElementById('saveBtn').disabled"), 60)
        time.sleep(1.5)
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        t.dismiss()
        t.js("() => document.getElementById('saveBtn').click()")
        time.sleep(1.2)
        t.button("Align photos")
        time.sleep(0.8)
        t.js("() => { const o = document.getElementById('dialogOverlay'); if (!o.classList.contains('hidden')) { const b = [...o.querySelectorAll('button')].find((x) => /^Use /.test(x.textContent.trim())) || o.querySelectorAll('button')[0]; b.click(); } }")
        t.wait(lambda: t.js("() => !!document.querySelector('.align-stage .align-tools') && !document.querySelector('.align-stage .align-wait')"), 20)
        time.sleep(0.8)
        st = lambda: t.js("() => { const s = document.querySelector('.align-stage'), b = s.querySelector('.align-tools').getBoundingClientRect(), r = s.getBoundingClientRect(), c = s.querySelector('.align-cross'), f = s.querySelector('.align-ratio').getBoundingClientRect(), cb = c.getBoundingClientRect(); return { near: s.classList.contains('tools-near'), barIn: b.left >= r.left && b.right <= r.right && b.top >= r.top, barOp: getComputedStyle(s.querySelector('.align-tools')).opacity, half: [Math.round(r.left - b.left), Math.round(b.width / 2)], tool: s.dataset.tool, tools: [...s.querySelectorAll('.align-tool')].map((x) => x.dataset.tool + (x.classList.contains('on') ? '*' : '')), guides: [...s.querySelectorAll('.align-guide')].map((x) => x.dataset.guide + (x.classList.contains('on') ? '*' : '')), cross: !c.classList.contains('hidden'), crossAt: [Math.round(cb.left - (f.left + f.width / 2)), Math.round(cb.top - (f.top + f.height / 2))], clean: s.classList.contains('clean'), clip: s.querySelector('.align-layers').style.clipPath, handle: getComputedStyle(s.querySelector('.align-handle')).display }; }")
        vals = lambda: t.js("() => [...document.querySelectorAll('.align-panel .align-ctl input')].map((i) => i.value)")
        d = st()
        check(t, "align tools: away from it the bar sits dim in its place, inside the big photo (no grip)", not d["near"] and d["barOp"] == "0.3" and d["barIn"], d)
        check(t, "align tools: the cross in the middle of the canvas is on from the start, with the handles", d["cross"] and abs(d["crossAt"][0]) <= 1 and abs(d["crossAt"][1]) <= 1 and not d["clean"] and d["handle"] != "none" and d["guides"] == ["cross*", "edges*", "size"], d)
        # Shift + alça (como o Shift do Photoshop): alças verdes com borda preta, as do meio de cada lado aparecem e o lado
        # oposto ao da alça fica parado (pedido do dono, 2026-12-09)
        hpos = lambda h: t.js("(h) => { const e = document.querySelector('.align-stage .align-handle-' + h); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, getComputedStyle(e).display, getComputedStyle(e).backgroundColor, getComputedStyle(e).borderTopColor]; }", h)
        before_side = hpos("r")[2]
        t.page.keyboard.down("Shift"); time.sleep(0.2)
        hr, hl = hpos("r"), hpos("l")
        sz0 = float(vals()[2])
        check(t, "Shift in Align photos: the side handles appear and the handles turn green with a black border", before_side == "none" and hr[2] != "none" and t.js("() => document.querySelector('.align-stage').classList.contains('shift-resize')") and hr[4] in ("rgb(0, 0, 0)",), (before_side, hr))
        t.page.mouse.move(hr[0], hr[1]); t.page.mouse.down()
        for k in range(1, 9): t.page.mouse.move(hr[0] + k * 5, hr[1]); time.sleep(0.02)
        t.page.mouse.up(); time.sleep(0.4)
        hl2 = hpos("l"); sz1 = float(vals()[2])
        check(t, "Shift + right handle: the photo grows to the right only, the left side stays where it was", sz1 > sz0 + 0.5 and abs(hl2[0] - hl[0]) <= 2.5 and abs(hl2[1] - hl[1]) <= 2.5, (sz0, sz1, hl, hl2))
        t.page.keyboard.up("Shift"); time.sleep(0.2)
        check(t, "Shift released: the side handles hide again", hpos("r")[2] == "none" and not t.js("() => document.querySelector('.align-stage').classList.contains('shift-resize')"))
        t.js("() => [...document.querySelectorAll('.align-panel button')].find((b) => b.textContent.trim() === 'Reset photo').click()"); time.sleep(0.6)
        # Dois cliques numa barra das References: volta à opacidade padrão (60%)
        t.js("() => { const i = document.querySelector('.align-panel .align-ref-me .align-opacity input'); i.value = '25'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); }"); time.sleep(0.2)
        t.page.dblclick(".align-panel .align-ref-me .align-opacity input"); time.sleep(0.3)
        op = t.js("() => { const i = document.querySelector('.align-panel .align-ref-me .align-opacity input'); return [i.value, i.parentNode.querySelector('.align-opval').textContent]; }")
        check(t, "References: double-click a slider and it goes back to the default opacity (60%)", op == ["60", "60%"], op)
        box = t.page.locator(".align-stage").bounding_box()
        t.page.mouse.move(box["x"] + 30, box["y"] + 60)
        time.sleep(0.5)
        d = st()
        check(t, "align tools: with the mouse in its area the bar lights up", d["near"] and d["barIn"] and d["barOp"] == "1", d)
        check(t, "align tools: six tool buttons (Select and Direct select share one) plus 'Edit all photos'; Select chosen from the start", [x for x in d["tools"] if x != "undefined"] == ["pointer*", "move", "rotate", "scale", "pan", "zoom"] and d["tool"] == "pointer" and t.js("() => !!document.querySelector('.align-stage .align-all-btn') && !document.querySelector('.align-stage .align-all-btn').classList.contains('on')"), d["tools"])
        # Grupo de ferramentas, como no Illustrator (decisão do dono, 2026-11-26): triângulo no canto, lista com o botão
        # direito ou segurando o esquerdo
        grp = t.js("() => { const b = document.querySelector('.align-tool[data-group]'); return { group: b.dataset.group, more: b.classList.contains('has-more'), mark: getComputedStyle(b, '::after').borderBottomWidth, others: [...document.querySelectorAll('.align-tool.has-more')].length }; }")
        check(t, "tool groups: the Select button holds Select and Direct select and shows the corner mark; the others hold one tool", grp["group"] == "pointer handles" and grp["more"] and grp["mark"] == "4px" and grp["others"] == 1, grp)
        t.page.click(".align-tool[data-group='pointer handles']", button="right"); time.sleep(0.3)
        fl = t.js("() => { const f = document.getElementById('alignFlyout'); return f ? [...f.querySelectorAll('.align-fly-item')].map((x) => x.textContent + (x.classList.contains('on') ? '*' : '')) : null; }")
        check(t, "tool groups: right-click opens the list with the tools of the group (name and letter), the current one lit", fl == ["SelectV*", "Direct selectA"], fl)
        t.page.click("#alignFlyout .align-fly-item[data-tool=handles]"); time.sleep(0.3)
        g2 = t.js("() => ({ tool: document.querySelector('.align-stage').dataset.tool, shown: document.querySelector('.align-tool[data-group]').dataset.tool, open: !!document.getElementById('alignFlyout') })")
        check(t, "tool groups: choosing in the list picks the tool, shows it on the button and closes the list", g2 == {"tool": "handles", "shown": "handles", "open": False}, g2)
        bb = t.page.locator(".align-tool[data-group='pointer handles']").bounding_box()
        t.page.mouse.move(bb["x"] + 10, bb["y"] + 10); t.page.mouse.down(); time.sleep(0.6)
        held = t.js("() => !!document.getElementById('alignFlyout')")
        ib = t.page.locator("#alignFlyout .align-fly-item[data-tool=pointer]").bounding_box() if held else None
        if ib: t.page.mouse.move(ib["x"] + 30, ib["y"] + 10, steps=4)
        t.page.mouse.up(); time.sleep(0.3)
        g3 = t.js("() => ({ tool: document.querySelector('.align-stage').dataset.tool, open: !!document.getElementById('alignFlyout') })")
        check(t, "tool groups: holding the left button opens the list; releasing over a tool picks it", held and g3 == {"tool": "pointer", "open": False}, (held, g3))
        t.page.click(".align-tool[data-group='pointer handles']", button="right"); time.sleep(0.2)
        t.page.keyboard.press("Escape"); time.sleep(0.2)
        check(t, "tool groups: Esc closes the list and nothing else", t.js("() => !document.getElementById('alignFlyout') && !!document.querySelector('.align-stage .align-tools')"))
        t.page.mouse.move(box["x"] + 30, box["y"] + 60); time.sleep(0.3)
        t.shot("align-tools-bar")
        cx, cy = box["x"] + box["width"] * 0.6, box["y"] + box["height"] * 0.5
        def drag(dx, dy):
            t.page.mouse.move(cx, cy); t.page.mouse.down(); t.page.mouse.move(cx + dx, cy + dy, steps=4); t.page.mouse.up(); time.sleep(0.5)
        def pick(sel):
            # (2026-12-19: Move, Rotate e Resize dividem um botão; a ferramenta que não está à vista é escolhida
            # pela lista do grupo, aberta com o botão direito)
            if not t.js("(q) => { const b = document.querySelector(q); if (b) b.click(); return !!b; }", sel):
                key = sel.split("data-tool=")[1].rstrip("]")
                t.page.click(".align-tool[data-group~='" + key + "']", button="right"); time.sleep(0.25)
                t.page.click("#alignFlyout .align-fly-item[data-tool=" + key + "]")
            time.sleep(0.3)
        v0 = vals()
        pick(".align-tool[data-tool=rotate]")
        drag(0, 60)
        v1 = vals()
        # (o giro pode obrigar a foto a crescer para continuar cobrindo o canvas: regra que já existia)
        check(t, "align tools: with Rotate, dragging anywhere turns the photo (and does not move it)", abs(float(v1[3]) - float(v0[3])) > 1 and [float(x) for x in v1[:2]] == [float(x) for x in v0[:2]], (v0, v1))
        pick(".align-tool[data-tool=scale]")
        drag(70, 0)
        v2 = vals()
        check(t, "align tools: with Scale, dragging anywhere resizes it (and does not turn or move it)", v2[2] != v1[2] and v2[3] == v1[3] and v2[:2] == v1[:2], (v1, v2))
        pick(".align-tool[data-tool=move]")
        drag(14, 9)
        v3 = vals()
        check(t, "align tools: with Move the photo, dragging moves it", v3[:2] != v2[:2] and v3[2:] == v2[2:], (v2, v3))
        pick(".align-tool[data-tool=pan]")
        drag(40, 25)
        v4 = vals()
        check(t, "align tools: with Move the view, dragging moves the view and leaves the photo as it is", v4 == v3, (v3, v4))
        pick(".align-guide[data-guide=cross]")
        pick(".align-guide[data-guide=edges]")
        d = st()
        check(t, "align tools: the two guides switch off on their own: no cross, no handles, nothing outside the canvas", not d["cross"] and d["clean"] and d["handle"] == "none" and d["clip"].startswith("inset(") and d["guides"] == ["cross", "edges", "size"] and d["tools"][4] == "pan*", d)
        t.page.mouse.move(box["x"] + box["width"] * 0.7, box["y"] + box["height"] * 0.5)
        time.sleep(1.2)
        t.shot("align-tools-clean")
        t.js("() => { exp_next = [...document.querySelectorAll('.export-strip li')][1]; if (exp_next) exp_next.click(); }")
        time.sleep(1.0)
        d = st()
        check(t, "align tools: the tool and the guides stay as chosen on the next photo", d["tool"] == "pan" and not d["cross"] and d["clean"], d)
        pick(".align-tool[data-tool=pointer]")
        pick(".align-guide[data-guide=cross]")
        pick(".align-guide[data-guide=edges]")
        # A barra começa a sumir assim que o mouse sai da área dela (sem espera)
        t.page.mouse.move(box["x"] + 5, box["y"] + box["height"] * 0.8); time.sleep(0.4)
        on_edge = t.js("() => document.querySelector('.align-stage').classList.contains('tools-near')")
        t.page.mouse.move(box["x"] + 30, box["y"] + 60); time.sleep(0.1)
        t.page.mouse.move(box["x"] + 120, box["y"] + 60); time.sleep(0.08)
        left = t.js("() => document.querySelector('.align-stage').classList.contains('tools-near')")
        check(t, "align tools: the bar shows with the mouse on the left edge and starts hiding as soon as it leaves the bar", on_edge and not left, (on_edge, left))
        # Pointer: em cima da foto, o cursor de mover (e arrastar move a foto); fora dela, o de deslocar a vista
        cur = lambda: t.js("() => { const s = document.querySelector('.align-stage'); return [s.dataset.over, getComputedStyle(s).cursor]; }")
        # (a foto precisa de folga para poder sair do lugar: a 100% a trava da área útil recusa o movimento)
        pick(".align-tool[data-tool=scale]")
        sx = box["x"] + box["width"] * 0.9
        t.page.mouse.move(sx, cy); t.page.mouse.down(); t.page.mouse.move(sx + 8, cy, steps=3); t.page.mouse.up(); time.sleep(0.5)
        pick(".align-tool[data-tool=pointer]")
        t.page.mouse.move(cx, cy); time.sleep(0.2)
        c_in = cur(); va = vals()
        drag(10, 6)
        vb = vals()
        t.page.mouse.move(box["x"] + box["width"] - 6, box["y"] + box["height"] - 6); time.sleep(0.2)
        c_out = cur()
        t.page.mouse.down(); t.page.mouse.move(box["x"] + box["width"] - 40, box["y"] + box["height"] - 30, steps=3); t.page.mouse.up(); time.sleep(0.4)
        vc = vals()
        check(t, "align tools: Pointer over the photo shows the move cursor and dragging moves the photo", c_in == ["in", "move"] and vb[:2] != va[:2], (c_in, va, vb))
        check(t, "align tools: Pointer outside the photo shows the hand and dragging moves the view only", c_out == ["out", "grab"] and vc == vb, (c_out, vb, vc))
        pick(".align-tool[data-tool=rotate]")
        check(t, "align tools: Rotate uses the round arrow cursor of the rotate handle", "url(" in cur()[1], cur())
        pick(".align-tool[data-tool=pointer]")
        # Atalhos: uma letra escolhe a ferramenta
        tool = lambda: t.js("() => document.querySelector('.align-stage').dataset.tool")
        got = []
        for k in "amrshzv":
            t.page.keyboard.press(k); time.sleep(0.15); got.append(tool())
        check(t, "align tools: the letters A M R S H Z V pick the tools", got == ["handles", "move", "rotate", "scale", "pan", "zoom", "pointer"], got)
        # Zoom: clicar aproxima em volta do ponto; com Alt, afasta
        zw = lambda: t.js("() => document.querySelector('.align-stage .align-ratio').getBoundingClientRect().width")
        t.page.keyboard.press("z"); time.sleep(0.15)
        z0 = zw(); vz = vals()
        t.page.mouse.click(cx, cy); time.sleep(0.3)
        z1 = zw()
        t.page.keyboard.down("Alt"); t.page.mouse.click(cx, cy); t.page.keyboard.up("Alt"); time.sleep(0.3)
        z2 = zw()
        check(t, "align tools: with Zoom, a click zooms the view in and Alt + click zooms out, without touching the photo", z1 > z0 * 1.4 and abs(z2 - z0) < 1 and vals() == vz, (z0, z1, z2))
        # Segurar e arrastar: para a direita aproxima, para a esquerda afasta; o cursor é a lupa sem sinal, na tela toda
        t.page.mouse.move(cx, cy); t.page.mouse.down(); t.page.mouse.move(cx + 80, cy, steps=4)
        z3 = zw(); zc = t.js("() => [getComputedStyle(document.querySelector('.align-stage')).cursor.slice(0, 4), getComputedStyle(document.querySelector('.export-settings h2, .export-settings')).cursor.slice(0, 4)]")
        t.page.mouse.move(cx - 60, cy, steps=4); z4 = zw()
        t.page.mouse.up(); time.sleep(0.3)
        check(t, "align tools: with Zoom, holding and dragging right zooms in and left zooms out, with the plain magnifier everywhere", z3 > z0 * 1.5 and z4 < z0 and zc == ["url(", "url("] and vals() == vz, (z0, z3, z4, zc))
        t.page.keyboard.down("Alt"); time.sleep(0.15)
        alt_cur = t.js("() => getComputedStyle(document.querySelector('.align-stage')).cursor")
        t.page.keyboard.up("Alt"); time.sleep(0.15)
        check(t, "align tools: holding Alt turns the Zoom cursor into zoom out at once, without moving the mouse", alt_cur == "zoom-out" and t.js("() => getComputedStyle(document.querySelector('.align-stage')).cursor") == "zoom-in", alt_cur)
        # Pinça do trackpad (roda + Ctrl sem a tecla Ctrl): zoom da vista, a foto não sai do lugar
        t.page.keyboard.press("v"); time.sleep(0.15)
        p0 = zw(); pv = vals()
        t.js("([x, y]) => document.querySelector('.align-stage').dispatchEvent(new WheelEvent('wheel', { deltaY: -20, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }))", [cx, cy]); time.sleep(0.5)
        check(t, "align tools: a trackpad pinch zooms the view and leaves the photo alone", zw() > p0 * 1.1 and vals() == pv, (p0, zw(), pv, vals()))
        # Ctrl + roda desloca a vista para cima e para baixo; com Alt junto, para os lados. A foto não se mexe
        pos = lambda: t.js("() => { const r = document.querySelector('.align-stage .align-ratio').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }")
        t.page.mouse.move(cx, cy)
        w0 = vals(); q0 = pos()
        t.page.keyboard.down("Control"); t.page.mouse.wheel(0, 30); time.sleep(0.3); q1 = pos()
        t.page.keyboard.down("Alt"); t.page.mouse.wheel(0, 30); time.sleep(0.3); q2 = pos()
        t.page.keyboard.up("Alt"); t.page.keyboard.up("Control"); time.sleep(0.3)
        check(t, "align tools: Ctrl + scroll pans the view up or down, Ctrl + Alt + scroll sideways, and the photo stays", q1[1] != q0[1] and q1[0] == q0[0] and q2[0] != q1[0] and q2[1] == q1[1] and vals() == w0, (q0, q1, q2))
        # Só as alças (A): arrastar no meio da foto ou fora dela não faz nada; a alça de canto muda o tamanho
        t.page.keyboard.press("a"); time.sleep(0.15)
        h0 = vals(); hq = pos()
        drag(20, 12)
        t.page.mouse.move(box["x"] + box["width"] - 6, box["y"] + box["height"] - 6); t.page.mouse.down(); t.page.mouse.move(box["x"] + box["width"] - 40, box["y"] + box["height"] - 30, steps=3); t.page.mouse.up(); time.sleep(0.3)
        still = vals() == h0 and pos() == hq
        hb = t.page.locator(".align-handle-br").bounding_box()
        t.page.mouse.move(hb["x"] + 5, hb["y"] + 5); t.page.mouse.down(); t.page.mouse.move(hb["x"] + 45, hb["y"] + 35, steps=3); t.page.mouse.up(); time.sleep(0.4)
        check(t, "align tools: with Handles only, dragging the photo or the empty area does nothing and a corner handle resizes (around the anchor, which starts on the canvas centre: the photo is off it, so Move follows)", still and vals()[2] != h0[2] and vals()[3] == h0[3], (h0, vals(), still))
        t.page.keyboard.press("v"); time.sleep(0.15)
        # Diminuir de uma vez só além do limite: a foto vai até o limite (não fica parada no tamanho de antes)
        pick(".align-tool[data-tool=scale]")
        sx = box["x"] + box["width"] * 0.9
        t.page.mouse.move(sx, cy); t.page.mouse.down(); t.page.mouse.move(sx + 60, cy, steps=3); t.page.mouse.up(); time.sleep(0.4)
        big = float(vals()[2])
        t.page.mouse.move(sx, cy); t.page.mouse.down(); t.page.mouse.move(cx + 3, cy, steps=1)
        res_cur = t.js("() => getComputedStyle(document.querySelector('.align-stage')).cursor")
        t.page.mouse.up(); time.sleep(0.4)
        small = float(vals()[2])
        t.page.mouse.move(sx, cy); t.page.mouse.down(); t.page.mouse.move(cx + 3, cy, steps=1); t.page.mouse.up(); time.sleep(0.4)
        again = float(vals()[2])
        check(t, "align tools: shrinking past the limit in one go stops at the limit, not before", small < big - 5 and abs(again - small) < 0.15, (big, small, again))
        check(t, "align tools: the cursor stays the resize one while the button is down", res_cur == "nwse-resize", res_cur)
        pick(".align-tool[data-tool=pointer]")
        # Botão apertado: o cursor do gesto vale fora da foto grande também
        t.page.mouse.move(cx, cy); t.page.mouse.down(); t.page.mouse.move(cx + 2, cy + 2)
        out_cur = t.js("() => getComputedStyle(document.querySelector('.export-settings')).cursor")
        t.page.mouse.up(); time.sleep(0.3)
        check(t, "align tools: while the button is down the cursor is the same outside the big photo", out_cur == "move" and not t.js("() => document.body.classList.contains('align-drag')"), out_cur)
        # Select, girando pela alça de cima: o cursor é o de girar, e não a mão da área fora da foto (gravação do dono)
        t.page.keyboard.press("v"); time.sleep(0.2)
        t.page.mouse.move(cx, cy)
        for _ in range(6):
            t.page.mouse.wheel(0, 40); time.sleep(0.05)
        time.sleep(0.3)
        rh = t.js("() => { const r = document.querySelector('.align-rot-handle').getBoundingClientRect(), s = document.querySelector('.align-stage').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.top > s.top && r.bottom < s.bottom]; }")
        t.page.mouse.move(rh[0] - 2, rh[1]); t.page.mouse.move(rh[0], rh[1]); t.page.mouse.down(); t.page.mouse.move(rh[0] + 8, rh[1] + 2); time.sleep(0.1)
        rot_cur = t.js("() => [getComputedStyle(document.querySelector('.align-stage')).cursor.slice(0, 4), getComputedStyle(document.querySelector('.export-settings')).cursor.slice(0, 4)]")
        t.page.mouse.move(rh[0], rh[1]); t.page.mouse.up(); time.sleep(0.3)
        t.page.keyboard.press("Control+z"); time.sleep(0.3)
        check(t, "align tools: with Select, rotating by the top handle keeps the rotate cursor (not the hand), inside and outside the big photo", rh[2] and rot_cur == ["url(", "url("], (rh, rot_cur))
        t.page.keyboard.press("Control+0"); t.page.keyboard.press("a"); time.sleep(0.3)
        # Caixas de número: só algarismos, vírgula ou ponto e o menos no começo; vazia = 0 (Size: 100)
        def field(i, text):
            f = t.page.locator(".align-panel .align-ctl input").nth(i); f.click(); t.page.keyboard.press("ControlOrMeta+a"); t.page.keyboard.press("Backspace")
            if text: t.page.keyboard.type(text)
            shown = f.input_value(); t.page.keyboard.press("Enter"); time.sleep(0.4); return shown
        field(3, "-0,001")  # (a caixa passa a mostrar "-0.00": o caso que já enganou a limpeza)
        typed = field(3, "a1x,5..2-")
        after = vals()[3]
        check(t, "align tools: the number boxes take only digits and one comma or dot", typed == "1,52" and abs(float(after) - 1.52) < 0.011, (typed, after))
        field(3, ""); field(2, ""); field(0, "")
        v = vals()
        check(t, "align tools: an emptied box goes back to 0 (Size: 100, or the smallest that still covers)", float(v[3]) == 0 and float(v[0]) == 0 and 99.9 <= float(v[2]) < 130, v)
        # Sair do Align photos e entrar de novo: a ferramenta volta a ser a Select
        pick(".align-tool[data-tool=rotate]")
        t.js("() => { const p = document.querySelector('.align-panel'); p.scrollTop = p.scrollHeight; p.dispatchEvent(new Event('scroll')); }"); time.sleep(0.2)
        t.button("Done aligning"); time.sleep(0.8)
        # Na aba Framing, a mão de arrastar só aparece quando arrastar faz algo (dono, 2026-11-26): foto com alinhamento
        # próprio se move no Align photos, então o cursor é o normal
        fr = t.js("() => { const b = document.querySelector('.crop-box'); return b ? { cursor: getComputedStyle(b).cursor, tag: (b.querySelector('.crop-tag') || {}).textContent || '' } : {}; }")
        check(t, "framing: the drag hand shows only when dragging does something (aligned photo: normal cursor; free photo: hand)",
              (fr.get("cursor") == "default") == ("Drag the photo" not in fr.get("tag", "")) and fr.get("cursor") in ("default", "grab"), fr)
        t.button("Align photos"); time.sleep(0.8)
        t.wait(lambda: t.js("() => !!document.querySelector('.align-stage .align-tools') && !document.querySelector('.align-stage .align-wait')"), 20)
        time.sleep(0.3)
        check(t, "align: entering Align photos again, the right column (References, This photo...) starts at the top", t.js("() => document.querySelector('.align-panel').scrollTop") == 0)
        check(t, "align tools: leaving Align photos and coming back picks Select again", t.js("() => document.querySelector('.align-stage').dataset.tool") == "pointer")
        # Caixa de número com o valor selecionado: uma letra não entra e também não apaga o que estava (gravação do dono, 2026-11-26)
        t.page.click(".align-panel .align-ctl input >> nth=2"); time.sleep(0.2)
        nb = t.js("() => document.querySelectorAll('.align-panel .align-ctl input')[2].value")
        t.page.keyboard.type("x"); time.sleep(0.1)
        n1 = t.js("() => document.querySelectorAll('.align-panel .align-ctl input')[2].value")
        t.page.keyboard.type("9"); time.sleep(0.1)
        n2 = t.js("() => document.querySelectorAll('.align-panel .align-ctl input')[2].value")
        t.page.keyboard.press("Escape"); time.sleep(0.2)
        check(t, "align numbers: with the value selected, a letter neither goes in nor erases it; a digit still replaces it", n1 == nb and n2 == "9", (nb, n1, n2))
        n3 = t.js("() => ({ still: !!document.querySelector('.align-stage .align-tools'), value: document.querySelectorAll('.align-panel .align-ctl input')[2].value })")
        check(t, "align numbers: Esc in the box only gives up what was typed; the screen stays", n3 == {"still": True, "value": nb}, n3)
        # O tocador do Align cameras também no Align photos do Export (pedido do dono, 2026-11-26)
        pb = t.js("() => { const b = document.getElementById('alignPlayBar'); return b ? { text: b.textContent, ids: [...b.querySelectorAll('button')].map((x) => x.id + (x.disabled ? '-' : '')).filter(Boolean), inStage: !!b.closest('.align-stage') } : {}; }")
        check(t, "export align: the play bar is over the big photo (‹ ▶ › Speed, Reverse loop, Stop off)", pb.get("inStage") and "Speed" in pb.get("text", "") and "Reverse loop" in pb.get("text", "") and pb.get("ids") == ["alignPlay", "alignPlayStop-"], pb)
        # A barra compacta como os outros painéis; Stop com ícone; forma K2 sem espaço; giro com dois dedos (2026-12-16)
        bar2 = t.js("() => { const b = document.getElementById('alignPlayBar'), s = document.getElementById('alignPlayStop'); return [Math.round(b.getBoundingClientRect().height), !!s.querySelector('svg'), s.textContent.trim(), s.getAttribute('aria-label'), b.classList.contains('compact')]; }")
        stopsee = lambda: t.js("() => { const s = document.getElementById('alignPlayStop'); return [getComputedStyle(s.querySelector('.stop-word')).display !== 'none', getComputedStyle(s.querySelector('.stop-icon')).display !== 'none']; }")
        stopw = stopsee()
        vp2 = t.page.viewport_size
        t.page.set_viewport_size({"width": 860, "height": vp2["height"]}); time.sleep(0.9)
        stopn = stopsee()
        bar3 = t.js("() => { const b = document.getElementById('alignPlayBar'), tl = document.querySelector('.align-stage .align-tools').getBoundingClientRect(), r = b.getBoundingClientRect(); return [b.classList.contains('compact'), getComputedStyle(b.querySelector('.pc-speed')).display !== 'none', getComputedStyle(document.getElementById('alignPlayStop')).display !== 'none', r.left >= tl.right || r.bottom <= tl.top || r.top >= tl.bottom, getComputedStyle(b.querySelector('.play-speed')).display]; }")
        t.page.set_viewport_size(vp2); time.sleep(0.8)
        check(t, "export align: the play bar is as low as the other play panels (30 px), Stop is the word; in a narrow window it turns compact (speed in one button, loop icon, Stop as an icon) clear of the tools",
              bar2[0] == 30 and bar2[1] and bar2[2] == "Stop" and stopw == [True, False] and (not bar3[0] or stopn == [False, True]) and bar2[3] == "Stop" and (not bar3[0] or (bar3[1] and bar3[2] and bar3[4] == "none")) and bar3[3], (bar2, bar3))
        # Redimensionando perto do ponto de troca, a forma depende só da largura (gravação do dono, 2026-12-16): antes,
        # a medida era tirada no meio da animação do Stop e a barra trocava de forma a cada passo
        isc = lambda: t.js("() => document.getElementById('alignPlayBar').classList.contains('compact')")
        setw = lambda w, wait: (t.page.set_viewport_size({"width": w, "height": vp2["height"]}), time.sleep(wait))
        settled = {}
        for w in range(vp2["width"], 699, -20):
            setw(w, 0.45); settled[w] = isc()
        edge = next((w for w in sorted(settled, reverse=True) if settled[w]), None)
        wrong = []
        if edge:
            # de 2 em 2 px, descendo e subindo pela faixa da troca: a forma só pode mudar uma vez em cada sentido
            seq = []
            for w in list(range(edge + 40, edge - 21, -2)) + list(range(edge - 20, edge + 41, 2)):
                t.page.set_viewport_size({"width": w, "height": vp2["height"]})
                t.page.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
                seq.append(isc())
            flips = sum(1 for a, b in zip(seq, seq[1:]) if a != b)
            if flips != 2: wrong.append("".join("c" if x else "F" for x in seq))
        t.page.set_viewport_size(vp2); time.sleep(0.8)
        check(t, "export align: resizing the window back and forth around the point where the play bar turns compact, its form depends only on the width (no flicker)", edge is not None and not wrong and not isc(), (edge, wrong))
        rotv = lambda: float(t.js("() => document.querySelectorAll('.align-ctl input')[3].value"))
        gest = lambda kind, rot: t.js("(a) => { const e = new Event(a[0], { bubbles: true, cancelable: true }); e.rotation = a[1]; document.querySelector('.align-stage').dispatchEvent(e); }", [kind, rot])
        r0 = rotv(); gest("gesturestart", 0); gest("gesturechange", 1.5); r1 = rotv(); gest("gesturechange", 4); gest("gesturechange", 5.5); gest("gesturechange", 6); gest("gestureend", 6); time.sleep(0.4); r2 = rotv()
        t.undo(); time.sleep(0.5); r3 = rotv()
        check(t, "export align: two fingers turning on the trackpad rotate the photo (nothing under 2°, then it follows the fingers), and ⌘Z takes it back",
              r1 == r0 and abs((r2 - r0) - 2.0) < 0.05 and abs(r3 - r0) < 0.05, (r0, r1, r2, r3))
        w0 = t.js("() => document.querySelector('.align-where').textContent")
        t.js("() => document.getElementById('alignPlay').click()"); time.sleep(0.5)
        p1 = t.js("() => ({ where: document.querySelector('.align-where').textContent, stage: document.querySelector('.align-stage').className, stop: document.getElementById('alignPlayStop').disabled })")
        time.sleep(1.2)
        p2 = t.js("() => document.querySelector('.align-where').textContent")
        check(t, "export align: Play shows the sequence in place (clean stage, photos changing, Stop on)", p1["where"].endswith("· playing") and p1["where"].startswith("Photo ") and "playing" in p1["stage"] and "clean" in p1["stage"] and not p1["stop"] and p2 != p1["where"], (p1, p2))
        t.js("() => document.getElementById('alignPlayStop').click()"); time.sleep(0.6)
        p3 = t.js("() => ({ where: document.querySelector('.align-where').textContent, stage: document.querySelector('.align-stage').className, tools: !!document.querySelector('.align-stage .align-tools') })")
        check(t, "export align: Stop goes back to adjusting, on the photo that was showing", "other photos" in p3["where"] and "playing" not in p3["stage"] and p3["tools"], (w0, p3))
        t.js("() => document.getElementById('alignPlay').click()"); time.sleep(0.4)
        t.button("Done aligning"); time.sleep(0.8)
        t.button("Align photos"); time.sleep(0.8)
        t.wait(lambda: t.js("() => !!document.querySelector('.align-stage .align-tools') && !document.querySelector('.align-stage .align-wait')"), 20)
        check(t, "export align: leaving while it plays stops it (coming back, it is not playing)", t.js("() => !document.querySelector('.align-stage').classList.contains('playing') && document.getElementById('alignPlayStop').disabled"))
        # Original | Aligned na janela principal (pedido do dono, 2026-12-16)
        t.button("Done aligning"); time.sleep(0.8)
        t.close_export(); time.sleep(1.5)
        mv = lambda: t.js("() => { const b = document.getElementById('sessionAlignView'), im = document.querySelector('#sessionGallery .stage img'); return { shown: !!b && !b.classList.contains('hidden'), labels: b ? [...b.children].map((x) => x.textContent) : [], on: b ? [...b.children].filter((x) => x.classList.contains('on')).map((x) => x.textContent) : [], src: (im.getAttribute('src') || '').slice(0, 60) + '|' + (im.getAttribute('src') || '').length, size: [im.naturalWidth, im.naturalHeight], left: b ? Math.round(b.getBoundingClientRect().left - document.querySelector('#sessionGallery .stage').getBoundingClientRect().left) : -1 }; }")
        t.wait(lambda: mv()["size"][0] not in (0, 1600), 10); m0 = mv()
        t.js("() => document.getElementById('sessionAlignView').children[0].click()"); time.sleep(1.5); m1 = mv()
        thumb1 = t.js("() => getComputedStyle(document.querySelector('#sessionGallery .carousel .frame-img')).backgroundImage.length")
        t.js("() => document.getElementById('sessionAlignView').children[1].click()"); time.sleep(1.5); m2 = mv()
        thumb2 = t.js("() => getComputedStyle(document.querySelector('#sessionGallery .carousel .frame-img')).backgroundImage.length")
        check(t, "main window: Original | Aligned sits over the big photo (top left), Aligned on by default; Original shows the photos as they are, Aligned the aligned and cropped ones, thumbnails too",
              m0["shown"] and m0["labels"] == ["Original", "Aligned"] and m0["on"] == ["Aligned"] and m0["left"] in (10, 11) and m1["on"] == ["Original"] and m1["src"] != m0["src"] and m2["src"] == m0["src"] and m2["on"] == ["Aligned"] and thumb1 != thumb2, (m0, m1, m2, thumb1, thumb2))
        # Sessão sem alinhamento: o Aligned fica desativado e o Original aceso (dono, 2026-12-16)
        t.js("() => { const st = [...document.querySelectorAll('#sessionGallery .stage-view button')]; window.__mv = (s) => ({ shown: !document.getElementById('sessionAlignView').classList.contains('hidden'), dis: [...document.getElementById('sessionAlignView').children].map((b) => b.disabled), on: [...document.getElementById('sessionAlignView').children].filter((b) => b.classList.contains('on')).map((b) => b.textContent) }); }")
        others = [x["name"] for x in t.sessions() if x["name"] != name]
        if others:
            t.open_session(others[0]); time.sleep(1.5)
            mp = t.js("() => window.__mv()")
            check(t, "main window: in a session with nothing to apply, Aligned is disabled and Original is the one lit; with something, Aligned is lit",
                  mp["shown"] and ((mp["dis"] == [False, True] and mp["on"] == ["Original"]) or (mp["dis"] == [False, False] and mp["on"] == ["Aligned"])), mp)
            t.open_session(name); time.sleep(1.0)
        check(t, "align tools: no page error", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        t.js("() => { try { localStorage.removeItem('stillpoint.alignPrefs'); } catch (e) {} }")
        t.restart_app()



def scenario_rig_new_from(t, name, photos):
    line("\n== Rig profile: a new profile takes each part from scratch, from the current rig or from another profile (owner, 2026-12-26)")
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    button = lambda: t.js("() => document.getElementById('rigProfileName').textContent")
    prof = lambda d, n: next((p for p in d["profiles"] if p["name"] == n), None)
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.restart_app()
    t.dismiss()
    t.wait(lambda: t.js("() => document.querySelectorAll('li.camera:not(.rig-miss-row)').length") >= 4, 20)
    for old in api("list")["profiles"]:
        api("delete", old["name"])
    api("none")
    api("new", "Base rig")
    api("new", "Work rig")  # (o perfil em uso; "Base rig" fica como outro perfil)
    t.js("() => window.onCoreEvent({ type: 'rigProfilesChanged' })")
    t.wait(lambda: button() == "Work rig", 5)
    d = api("list")
    check(t, "new-from: the list of profiles says which parts each one has", prof(d, "Base rig") and prof(d, "Base rig")["hasOrder"] and prof(d, "Base rig")["hasSettings"] and not prof(d, "Base rig")["hasAlignment"], prof(d, "Base rig"))
    def open_new(nm):
        if not t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"):  # (o menu fica aberto atrás das perguntas)
            t.js("() => document.getElementById('rigProfileBtn').click()")
        t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"), 5)
        t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
        t.page.fill("#promptInput", nm); time.sleep(0.2)
        t.js("() => document.getElementById('promptOk').click()")
        t.wait(lambda: (t.dialog_title() or "").startswith('Start "' + nm + '"'), 5)
    cards = lambda: t.js("""() => [...document.querySelectorAll('#dialogOverlay .rig-new-card')].map(c => ({ part: c.dataset.part, lab: c.querySelector('.rig-new-lab span').textContent, icon: !!c.querySelector('.rig-new-lab svg'),
        val: c.querySelector('select').value, opts: [...c.querySelector('select').options].map(o => o.textContent), note: c.querySelector('.rig-new-note').textContent }))""")
    pick = lambda part, v: t.js("(a) => { const s = document.querySelector('#dialogOverlay .rig-new-card[data-part=\"' + a[0] + '\"] select'); s.value = a[1]; s.dispatchEvent(new Event('change', { bubbles: true })); }", [part, v])
    open_new("Mixed rig")
    c = cards()
    btns = t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)")
    check(t, "new-from: after the name, the window has three boxes (Camera order, Camera settings, Camera alignment), each with its icon and a list that starts on 'From scratch'",
          [x["lab"] for x in c] == ["Camera order", "Camera settings", "Camera alignment"] and all(x["icon"] and x["val"] == "" and x["opts"][0] == "From scratch" for x in c) and btns == ["Cancel", "Create profile"], (c, btns))
    # (D1, 2026-12-28) lista aberta: título antes dos perfis, ícone de rig neles; caixa fechada com o ícone só com perfil escolhido
    t.page.click("#dialogOverlay .rig-new-card select"); time.sleep(0.4)
    d1 = t.js("() => [...document.querySelector('.select-menu').children].map(e => e.tagName === 'BUTTON' ? [e.textContent, !!e.querySelector('.opt-icon')] : e.textContent)")
    t.page.keyboard.press("Escape"); time.sleep(0.3)
    d1 += t.js("() => { const s = document.querySelector('#dialogOverlay .rig-new-card select'), had = s.classList.contains('from-prof'); s.value = 'Base rig'; s.dispatchEvent(new Event('change')); const on = s.classList.contains('from-prof') && getComputedStyle(s).backgroundImage.split('url(').length === 3; s.value = ''; s.dispatchEvent(new Event('change')); return [had || s.classList.contains('from-prof'), on]; }")
    check(t, "new-from: each list offers the current rig and the profiles that have that part (nothing has an alignment here, so that list only has From scratch)",
          c[0]["opts"] == ["From scratch", "Work rig", "Base rig"] and c[1]["opts"] == ["From scratch", "Work rig", "Base rig"]
          and t.js("() => [...document.querySelector('#dialogOverlay .rig-new-card select').options].map(o => [o.value, o.dataset.tag || ''])") == [["", ""], ["@current", "Current rig"], ["Base rig", ""]] and c[2]["opts"] == ["From scratch"] and d1 == [["From scratch", False], "Copy from a profile", ["Work rigCurrent rig", True], ["Base rig", True], False, True], [x["opts"] for x in c])
    pick("order", "Base rig"); pick("settings", "@current"); time.sleep(0.8)
    t.shot("rig-new-from")
    geo = t.js("""() => { const d = document.querySelector('#dialogOverlay .dialog').getBoundingClientRect(), tx = document.getElementById('dialogTitle'), r = [...document.querySelectorAll('#dialogOverlay .rig-new-card')];
        const padL = parseFloat(getComputedStyle(tx).paddingLeft);
        return { left: r.map(c => Math.round(c.querySelector('svg').getBoundingClientRect().left - d.left - padL)), right: r.map(c => Math.round(d.right - c.querySelector('select').getBoundingClientRect().right - padL)),
          mid: r.map(c => { const s = c.querySelector('select').getBoundingClientRect(), l = c.querySelector('.rig-new-lab span').getBoundingClientRect(), i = c.querySelector('svg').getBoundingClientRect(); return [Math.round(Math.abs((s.top + s.bottom) / 2 - (l.top + l.bottom) / 2)), Math.round(Math.abs((s.top + s.bottom) / 2 - (i.top + i.bottom) / 2))]; }),
          oneLine: r.every(c => c.querySelector('.rig-new-note').getBoundingClientRect().height < 20), gaps: r.slice(1).map((c, k) => Math.round(c.getBoundingClientRect().top - r[k].getBoundingClientRect().bottom)) }; }""")
    check(t, "new-from: the rows start and end on the same margins as the title; icon and name sit at the height of the list; each note fits one line",
          all(abs(x) <= 1 for x in geo["left"]) and all(abs(x) <= 1 for x in geo["right"]) and all(a <= 1 and b <= 1 for a, b in geo["mid"]) and geo["oneLine"], geo)
    c2 = cards()
    check(t, "new-from: the line under each list says what that choice brings", c2[0]["note"].startswith("Saved ") and "4 cameras" in c2[0]["note"] and c2[1]["note"].startswith("The rig in use, as the cameras are now") and c2[2]["note"].startswith("Starts empty"), [x["note"] for x in c2])
    t.button("Create profile")
    t.wait(lambda: button() == "Mixed rig", 15)
    # (2026-12-27: com alguma parte do zero, vem a pergunta da configuração guiada; aqui fica para depois)
    asked = t.wait(lambda: (t.dialog_title() or "") == 'Set up "Mixed rig" now?', 8)
    g = t.js("() => [...document.querySelectorAll('#dialogOverlay .gs-card')].map(c => [c.dataset.part, c.querySelector('input').checked, c.querySelector('.gs-note').textContent, c.querySelector('.gs-num').textContent])")
    check(t, "new-from: with a part left from scratch, the guided setup is offered; the parts that came from a profile or from the current rig come unchecked",
          asked and g == [["order", False, 'Copied from "Base rig"', "Skipped"], ["settings", False, 'Copied from "Work rig"', "Skipped"], ["alignment", True, "Empty", "Step 1"]], g)
    t.dialog_click("Later")
    time.sleep(1.0)
    t.dismiss()
    d = api("list")
    m = prof(d, "Mixed rig")
    check(t, "new-from: order from one profile and settings from the current rig make a profile with those two parts and no alignment, and it is the one in use",
          d["current"] == "Mixed rig" and bool(m) and m["hasOrder"] and m["hasSettings"] and not m["hasAlignment"] and m["cameras"] == 4, (d["current"], m))
    t.undo()
    check(t, "new-from: ⌘Z takes the new profile away and 'Work rig' is in use again", t.wait(lambda: button() == "Work rig" and not prof(api("list"), "Mixed rig"), 15), (button(), [p["name"] for p in api("list")["profiles"]]))
    t.dismiss()
    open_new("Empty rig")
    t.button("Create profile")
    t.wait(lambda: button() == "Empty rig", 10)
    t.wait(lambda: (t.dialog_title() or "") == 'Set up "Empty rig" now?', 8); t.dialog_click("Later"); time.sleep(0.4)
    e = prof(api("list"), "Empty rig")
    check(t, "new-from: left as it comes, everything from scratch, the profile starts empty", bool(e) and not e["hasOrder"] and not e["hasSettings"] and not e["hasAlignment"], e)
    t.dismiss()
    # Duplicar um perfil (D1): ícone entre renomear e apagar
    if not t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"):
        t.js("() => document.getElementById('rigProfileBtn').click()")
    t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-icon.dup')"), 5)
    ic = t.js("() => [...document.querySelector('.rig-profile-menu .rig-prof-row').querySelectorAll('.rig-prof-icon')].map(b => b.className.replace('rig-prof-icon ', '') + ':' + b.title)")
    check(t, "duplicate: each profile in the menu has three icons in a row: rename, duplicate, delete", [x.split(":")[0] for x in ic] == ["edit", "dup", "del"] and ic[1].startswith('dup:Duplicate "'), ic)
    cur0 = api("list")["current"]
    src_name = ic[1].split('"')[1]
    t.js("() => document.querySelector('.rig-profile-menu .rig-prof-row .rig-prof-icon.dup').click()"); time.sleep(0.5)
    pr = t.js("() => [document.getElementById('promptTitle').textContent, document.getElementById('promptInput').value, document.getElementById('promptOk').textContent]")
    check(t, "duplicate: it asks for the name, already suggested, with a Duplicate button", pr == ["Duplicate rig profile", src_name + " 2", "Duplicate"], pr)
    t.js("() => document.getElementById('promptOk').click()")
    t.wait(lambda: prof(api("list"), src_name + " 2"), 8)
    d = api("list"); a0, b0 = prof(d, src_name), prof(d, src_name + " 2")
    same = bool(a0 and b0) and all(a0[k] == b0[k] for k in ("cameras", "hasOrder", "hasSettings", "hasAlignment"))
    check(t, "duplicate: the copy has the same parts and cameras, and the profile in use does not change", same and d["current"] == cur0, (a0, b0, d["current"], cur0))
    t.shot("rig-duplicate")
    t.undo()
    check(t, "duplicate: ⌘Z takes the copy away", t.wait(lambda: not prof(api("list"), src_name + " 2"), 8))
    t.page.keyboard.press("Escape"); time.sleep(0.3)
    for old in api("list")["profiles"]:
        api("delete", old["name"])
    api("none")


def scenario_rig_setup(t, name, photos):
    line("\n== Rig profile: guided setup of a new profile (G1c and R1 to R7; owner, 2026-12-27)")
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    button = lambda: t.js("() => document.getElementById('rigProfileName').textContent")
    prof = lambda d, n: next((p for p in d["profiles"] if p["name"] == n), None)
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_FOCAL"] = "35"
    _photos_was = t.env.get("STILLPOINT_FAKE_PHOTOS")
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.dismiss()
        t.wait(lambda: t.js("() => document.querySelectorAll('li.camera:not(.rig-miss-row)').length") >= 4, 20)
        time.sleep(3)
        for old in api("list")["profiles"]:
            api("delete", old["name"])
        api("none")
        api("new", "Base rig")
        api("new", "Work rig")
        t.js("() => window.onCoreEvent({ type: 'rigProfilesChanged' })")
        t.wait(lambda: button() == "Work rig", 5)
        def open_new(nm, picks=()):
            if not t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"):
                t.js("() => document.getElementById('rigProfileBtn').click()")
            t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"), 5)
            t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
            t.page.fill("#promptInput", nm); time.sleep(0.2)
            t.js("() => document.getElementById('promptOk').click()")
            t.wait(lambda: (t.dialog_title() or "").startswith('Start "' + nm + '"'), 5)
            for part, v in picks:
                t.js("(a) => { const s = document.querySelector('#dialogOverlay .rig-new-card[data-part=\"' + a[0] + '\"] select'); s.value = a[1]; s.dispatchEvent(new Event('change', { bubbles: true })); }", [part, v])
            time.sleep(0.3)
            t.button("Create profile")
            return t.wait(lambda: (t.dialog_title() or "") == 'Set up "' + nm + '" now?', 15)
        cards = lambda: t.js("() => [...document.querySelectorAll('#dialogOverlay .gs-card')].map(c => [c.dataset.part, c.querySelector('input').checked, c.classList.contains('off'), c.querySelector('.gs-name').textContent, c.querySelector('.gs-note').textContent, c.querySelector('.gs-num').textContent, !!c.querySelector('svg')])")
        tick = lambda part: (t.js("(p) => document.querySelector('#dialogOverlay .gs-card[data-part=' + p + '] input').click()", part), time.sleep(0.2))
        go_off = lambda: t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => [b.textContent, b.disabled])")
        asked = open_new("Night shoot", [("order", "Base rig")])
        c = cards()
        row = t.js("() => { const r = [...document.querySelectorAll('#dialogOverlay .gs-card')].map(c => c.getBoundingClientRect()); return r.every(x => Math.abs(x.top - r[0].top) < 1 && Math.abs(x.height - r[0].height) < 1) && r[1].left > r[0].right && r[2].left > r[1].right; }")
        check(t, "setup: after Create profile, the question has three boxes side by side (Camera order, Camera settings, Camera alignment), each with its icon; the part copied from another profile comes unchecked and 'Skipped', the others are Step 1 and Step 2; Later / Set up now",
              asked and c == [["order", False, True, "Camera order", 'Copied from "Base rig"', "Skipped", True], ["settings", True, False, "Camera settings", "Empty", "Step 1", True], ["alignment", True, False, "Camera alignment", "Empty", "Step 2", True]]
              and row and go_off() == [["Later", False], ["Set up now", False]], (c, row, go_off()))
        tick("order")
        n3 = [x[5] for x in cards()]
        tick("order"); tick("settings"); tick("alignment")
        none = (go_off(), [x[5] for x in cards()])
        tick("order"); tick("settings"); tick("alignment")
        check(t, "setup: ticking a box renumbers the steps; with nothing ticked, Set up now is off",
              n3 == ["Step 1", "Step 2", "Step 3"] and none == ([["Later", False], ["Set up now", True]], ["Skipped", "Skipped", "Skipped"]) and [x[5] for x in cards()] == ["Step 1", "Step 2", "Step 3"], (n3, none))
        t.shot("setup-ask")
        t.dialog_click("Set up now"); time.sleep(1.0)
        ofoot = lambda: t.js("() => [...document.querySelectorAll('#orderSetupFoot button')].map(b => b.textContent + (b.disabled ? '-' : ''))")
        osteps = lambda: t.js("() => [...document.querySelectorAll('#orderSteps .cs-step')].map(b => b.textContent + (b.classList.contains('on') ? '*' : ''))")
        o1 = t.js("""() => { const o = document.getElementById('orderOverlay'), sh = o.querySelector('.sheet'), r = sh.getBoundingClientRect();
            return { open: !o.classList.contains('hidden'), title: sh.querySelector('h3').textContent, frames: o.querySelectorAll('#orderGallery .carousel li').length, old: getComputedStyle(o.querySelector('.sheet-actions')).display,
              menu: !!document.querySelector('.rig-profile-menu'), clickable: [...o.querySelectorAll('#orderSteps .cs-step')].some(b => b.tagName === 'BUTTON'), rect: [Math.round(r.width), Math.round(r.height), Math.round(r.top)] }; }""")
        check(t, "setup: Set up now opens step 1 Camera order without firing anything: the title, the steps (the open one with its name, the others only the number, not clickable), Cancel on the left, Skip this part and Take the photos on the right",
              o1["open"] and o1["title"] == "Set up the rig profile \u201cNight shoot\u201d" and osteps() == ["1 Camera order*", "2", "3"] and o1["frames"] == 0 and o1["old"] == "none" and not o1["menu"] and not o1["clickable"]
              and ofoot() == ["Cancel", "Skip this part", "Take the photos"], (o1, osteps(), ofoot()))
        t.js("() => [...document.querySelectorAll('#orderSetupFoot button')].find(b => b.textContent === 'Take the photos').click()")
        got = t.wait(lambda: t.js("() => document.querySelectorAll('#orderGallery .carousel li').length") >= 4 and ofoot() == ["Cancel", "Skip this part", "Take new photos", "Camera settings →"], 40)
        check(t, "setup: with the photos, the footer has Take new photos and 'Camera settings →'", got, ofoot())
        t.shot("setup-order")
        hit = lambda sel, label: (t.js("(a) => [...document.querySelectorAll(a[0] + ' button')].find(b => b.textContent === a[1]).click()", [sel, label]), time.sleep(0.3))
        hit("#orderSetupFoot", "Camera settings →")
        cs_open = lambda: t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden') && document.getElementById('orderOverlay').classList.contains('hidden')")
        csteps = lambda: t.js("() => [...document.querySelectorAll('#csSetupSteps .cs-step')].map(b => b.textContent + (b.classList.contains('on') ? '*' : ''))")
        cfoot = lambda: t.js("() => [...document.querySelectorAll('#csSetupFoot button')].map(b => b.textContent + (b.disabled ? '-' : ''))")
        ok2 = t.wait(lambda: cs_open() and prof(api("list"), "Night shoot")["hasOrder"], 20); time.sleep(1.0)
        c1 = t.js("""() => { const o = document.getElementById('camSettingsOverlay'), sh = o.querySelector('.cs-sheet'), r = sh.getBoundingClientRect(), m = document.getElementById('csMatchBtn');
            return { title: document.getElementById('csTitleText').textContent, done: getComputedStyle(document.getElementById('csDone')).display, tip: getComputedStyle(sh.querySelector('.cs-head h3 > .info-tip')).display,
              match: m.classList.contains('btn-primary'), rect: [Math.round(r.width), Math.round(r.height), Math.round(r.top)], rows: o.querySelectorAll('#csBody tr, #csBody .cs-row').length,
              order: [...sh.children].filter(e => getComputedStyle(e).display !== 'none').map(e => e.id || e.className).join('|') }; }""")
        check(t, "setup: 'Camera settings →' saves the camera order in the profile and opens step 2 in a window of the same size: its tools in their own line under the title (F1), the Camera settings table, and below it Cancel, '← Camera order', Skip this part, 'Camera alignment →' (the only main button)",
              ok2 and c1["title"] == "Set up the rig profile \u201cNight shoot\u201d" and csteps() == ["1 ✓", "2 Camera settings*", "3"] and cfoot() == ["Cancel", "← Camera order", "Skip this part", "Camera alignment →"]
              and c1["done"] == "none" and c1["tip"] != "none" and not c1["match"] and c1["rect"] == o1["rect"] and c1["order"].startswith("cs-head|cs-foot|") and c1["order"].endswith("csBody|csSetupFoot"), (c1, o1["rect"], csteps(), cfoot()))
        # (formas SA e T3, escolhas do dono em 2026-12-28) Match automatically dentro da etapa
        t.js("() => document.getElementById('csMatchBtn').click()"); time.sleep(1.5)
        tq = "() => { const on = document.querySelector('#csSetupSteps .cs-step.on'), m = document.getElementById('csMatch'), n = document.querySelector('.gs-tool-note'), h = document.querySelector('#camSettingsOverlay .cs-head').getBoundingClientRect(); return { open: !m.classList.contains('hidden'), chip: on.textContent, sub: on.dataset.sub || '', prog: [...on.querySelectorAll('.cs-sub-prog i')].map(i => i.classList.contains('on') ? '1' : '0').join(''), line: document.getElementById('csHelpText').textContent.slice(0, 31), head: getComputedStyle(m.querySelector('.cs-match-head')).display, note: n ? n.textContent.slice(0, 31) : '', below: Math.abs(m.getBoundingClientRect().top - h.bottom) < 2 }; }"
        m1 = t.js(tq)
        hit("#csMatch", "Cancel"); time.sleep(0.8)
        m2 = t.js(tq)
        check(t, "setup: Match automatically opens inside the step: the top of the setup stays, the step button says '2 Camera settings › Match automatically' with three dashes, the line under the title carries the instruction of the tool's screen (L1), and the tool's own title is gone; Cancel brings the step back",
              m1 == {"open": True, "chip": "2 Camera settings›Match automatically", "sub": "Match automatically", "prog": "100", "line": "Choose what the app may change.", "head": "none", "note": "", "below": True}
              and t.js("() => { const s = document.querySelector('#camSettingsOverlay .cs-sheet'), f = s.querySelector('.cs-foot'); return f.previousElementSibling === s.querySelector('.cs-head') && f.getBoundingClientRect().bottom <= document.getElementById('csBody').getBoundingClientRect().top + 1; }")
              and not m2["open"] and m2["chip"] == "2 Camera settings" and m2["line"].startswith("Camera settings: set every"), (m1, m2))
        ph = t.js("() => { const b = document.getElementById('csTestBox'); return [!b.classList.contains('hidden'), b.classList.contains('collapsed'), b.querySelector('.gallery-title').textContent, b.querySelectorAll('.carousel li').length, [...b.querySelectorAll('.gallery-actions button')].filter(x => getComputedStyle(x).display !== 'none').map(x => x.textContent)]; }")
        check(t, "setup: the photos taken in the Camera order step are in Camera settings, folded (Show photos)", ph == [True, True, "Test shot", 4, ["Show photos"]], ph)
        t.shot("setup-settings")
        # (dono, 2026-12-28: as fotos do rig são um conjunto só. O primeiro Test shot só mostra as da etapa 1; o
        # seguinte tira outras, e essas valem ao voltar para a etapa 1)
        tb = lambda: t.js("() => { const b = document.getElementById('csTestBox'), sh = document.querySelector('#camSettingsOverlay .cs-sheet'); return [b.classList.contains('collapsed'), sh.classList.contains('capturing'), b.classList.contains('has-photos')]; }")
        t.js("() => document.getElementById('csTest').click()"); time.sleep(1.2)
        ts1 = tb()
        t.js("() => document.getElementById('csTest').click()"); time.sleep(0.4)
        ts2 = tb()
        ts3 = t.wait(lambda: tb() == [False, False, True], 40); time.sleep(1.0)
        check(t, "setup: with the photos of step 1 folded, the first Test shot only shows them; the next one takes new photos", ts1 == [False, False, True] and ts2[1] and ts3, (ts1, ts2, tb()))
        hit("#csSetupFoot", "← Camera order"); time.sleep(0.8)
        back = t.js("() => [!document.getElementById('orderOverlay').classList.contains('hidden'), document.getElementById('camSettingsOverlay').classList.contains('hidden'), document.querySelectorAll('#orderGallery .carousel li').length]")
        check(t, "setup: '← Camera order' goes back to step 1 with the photos of the Test shot", back == [True, True, 4] and osteps() == ["1 Camera order*", "2", "3"], (back, osteps()))
        hit("#orderSetupFoot", "Camera settings →")
        t.wait(cs_open, 20); time.sleep(0.8)
        t.page.keyboard.press("Escape"); time.sleep(0.5)
        ask = [t.dialog_title(), t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)")]
        t.dialog_click("Keep setting up"); time.sleep(0.4)
        check(t, "setup: Esc asks before leaving (Keep setting up / Leave), and Keep setting up stays", ask == ["Leave the setup?", ["Keep setting up", "Leave"]] and cs_open() and cfoot()[-1] == "Camera alignment →", (ask, cfoot()))
        hit("#csSetupFoot", "Camera alignment →")
        choice = lambda: t.js("() => { const o = document.getElementById('alModeOverlay'); return o.classList.contains('hidden') ? null : [...o.querySelectorAll('.al-mode-actions button')].map(b => b.textContent + (b.disabled ? '-' : '')); }")
        ok3 = t.wait(lambda: choice() is not None and prof(api("list"), "Night shoot")["hasSettings"], 20)
        check(t, "setup: 'Camera alignment →' saves the camera settings in the profile and opens the choice window of the alignment over the window (step 3 lit): Cancel, Skip this part, 'Use the photos of step 1', Fire",
              ok3 and choice() == ["Cancel", "Skip this part", "Use the photos of step 1", "Fire"] and csteps() == ["1 ✓", "2 ✓", "3 Camera alignment*"] and cfoot() == ["Cancel", "← Camera settings", "Skip this part"]
              and t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden')"), (choice(), csteps(), cfoot()))
        t.shot("setup-choice")
        hit("#alModeOverlay .al-mode-actions", "Cancel"); time.sleep(0.6)
        check(t, "setup: Cancel in the choice window goes back to step 2", choice() is None and csteps() == ["1 ✓", "2 Camera settings*", "3"] and cfoot()[-1] == "Camera alignment →" and cs_open(), (choice(), csteps(), cfoot()))
        hit("#csSetupFoot", "Camera alignment →")
        t.wait(lambda: choice() is not None, 15)
        hit("#alModeOverlay .al-mode-actions", "Use the photos of step 1")
        ok4 = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item').length === 4 && document.getElementById('alModeOverlay').classList.contains('hidden')"), 40); time.sleep(1.0)
        alv = lambda: t.js("""() => { const b = document.querySelector('#csAlignSetupSteps .cs-step.on'), sh = document.querySelector('#camSettingsOverlay .cs-sheet'), r = sh.getBoundingClientRect();
            return { title: document.getElementById('csAlignTitle').textContent, steps: [...document.querySelectorAll('#csAlignSetupSteps .cs-step')].map(x => x.dataset.full + (x.classList.contains('on') ? '*' : '')), sub: b ? b.dataset.sub : '',
              prog: b ? [...b.querySelectorAll('.cs-sub-prog i')].map(i => i.classList.contains('on') ? '1' : '0').join('') : '', own: document.querySelector('#csAlign .cs-match-head .cs-steps:not(#csAlignSetupSteps)').classList.contains('hidden'),
              foot: [...document.querySelectorAll('#csAlignFoot button')].map(x => x.textContent + (x.disabled ? '-' : '')), rect: [Math.round(r.width), Math.round(r.height), Math.round(r.top)], bar: getComputedStyle(document.getElementById('csSetupFoot')).display }; }""")
        a1 = alv()
        check(t, "setup: 'Use the photos of step 1' opens Mark and aim with no new shot, in the same window: the step button says '3 Camera alignment › Mark and aim' with two dashes; Cancel and ← Back on the left, Skip this part, Fire again and 'Review →' on the right",
              ok4 and a1["title"] == "Set up the rig profile \u201cNight shoot\u201d" and a1["steps"] == ["1 Camera order", "2 Camera settings", "3 Camera alignment*"] and a1["sub"] == "Mark and aim" and a1["prog"] == "10" and a1["own"]
              and a1["foot"] == ["Cancel", "← Back", "Skip this part", "Fire again", "Review →-"] and a1["rect"] == o1["rect"] and a1["bar"] == "none", a1)
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(d for d in os.listdir(order_dir) if not d.startswith("."))[-1]
        sel = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        f = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + sel + "_IMG_" in x][0]
        centers = _mark_centers(os.path.join(order_dir, sess, f))
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        dots = lambda: t.js("() => document.querySelectorAll('#csAlignMain .al-dot.num').length")
        for k in range(3):
            for _ in range(3):
                n0 = dots(); x, y = box["x"] + centers[k][0] * box["width"], box["y"] + centers[k][1] * box["height"]
                t.page.mouse.move(x, y); time.sleep(0.3); t.page.mouse.click(x, y); time.sleep(0.5)
                if dots() > n0 or k == 2: break
        found = t.wait(lambda: t.js("() => document.querySelectorAll('#csAlignMain .ma-item.ready, #csAlignMain .ma-item.needs').length === 4") and alv()["foot"][-1] == "Review →", 40)
        t.shot("setup-mark")
        hit("#csAlignFoot", "Review →")
        rev = t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage') && !document.querySelector('#csAlignMain .align-wait')"), 30); time.sleep(2.0)
        a2 = alv()
        check(t, "setup: Review is the last screen: '← Mark and aim' on the left and Finish setup on the right", found and rev and a2["sub"] == "Review" and a2["prog"] == "11" and a2["foot"] == ["Cancel", "← Mark and aim", "Finish setup"], a2)
        t.shot("setup-review")
        # (as câmeras simuladas têm formatos diferentes: sem proporção escolhida, o Finish setup avisa e não grava, como o Save alignment)
        hit("#csAlignFoot", "Finish setup"); time.sleep(0.6)
        held = [t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden')"), prof(api("list"), "Night shoot")["hasAlignment"]]
        # (com uma proporção já escolhida por um cenário anterior, o Finish setup grava direto)
        check(t, "setup: with the cameras in different shapes and no ratio chosen, Finish setup asks for the aspect ratio first and saves nothing", held in ([True, False], [False, True]), held)
        if held == [True, False]:
            t.js("() => [...document.querySelectorAll('#alignNewSessions .export-row:not(#alignNewRes) .segmented:not(.orient-seg) button')].find(b => b.textContent.trim() === '3:2').click()"); time.sleep(0.8)
            hit("#csAlignFoot", "Finish setup")
        fin = t.wait(lambda: t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')") and prof(api("list"), "Night shoot")["hasAlignment"], 30); time.sleep(0.8)
        d = api("list"); m = prof(d, "Night shoot")
        after = t.js("() => [document.getElementById('csTitleText').textContent, document.getElementById('csMatchBtn').classList.contains('btn-primary'), document.querySelector('#camSettingsOverlay .cs-sheet').classList.contains('gset'), document.querySelector('#orderOverlay .sheet').classList.contains('gset')]")
        check(t, "setup: Finish setup saves the alignment in the profile and closes the window: the profile is in use with its three parts, and Camera settings is back to its own look",
              fin and d["current"] == "Night shoot" and m["hasOrder"] and m["hasSettings"] and m["hasAlignment"] and after == ["Camera settings", True, False, False], (m, after))
        # (dono, 2026-12-28) ⌘Z do Finish setup: volta para a tela do alinhamento como estava (Review), não para a escolha
        t.page.keyboard.press("Control+z")
        u1 = t.wait(lambda: t.js("() => !!document.querySelector('#csAlignMain .align-stage') && !document.getElementById('camSettingsOverlay').classList.contains('hidden') && document.getElementById('alModeOverlay').classList.contains('hidden')"), 15); time.sleep(1.5)
        a3 = alv()
        u2 = prof(api("list"), "Night shoot")["hasAlignment"]
        t.page.keyboard.press("Control+Shift+z")
        u3 = t.wait(lambda: t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')") and prof(api("list"), "Night shoot")["hasAlignment"], 15)
        check(t, "setup: ⌘Z after Finish setup opens the Review screen of the alignment again, as it was, with the alignment out of the profile; ⇧⌘Z finishes again",
              u1 and a3["sub"] == "Review" and a3["foot"] == ["Cancel", "← Mark and aim", "Finish setup"] and u2 is False and u3, (u1, a3, u2))
        t.dismiss()
        # Só uma parte marcada: o roteiro tem uma etapa; Cancel sai e o que não foi gravado fica vazio
        asked = open_new("Day shoot")
        tick("order"); tick("alignment")
        t.dialog_click("Set up now")
        one = t.wait(lambda: cs_open() and csteps() == ["1 Camera settings*"], 15)
        check(t, "setup: with only Camera settings ticked, the window opens on it as the only step: Cancel, Skip this part, Finish setup (no back button)", asked and one and cfoot() == ["Cancel", "Skip this part", "Finish setup"], (csteps(), cfoot()))
        t.shot("setup-one-step")
        hit("#csSetupFoot", "Cancel"); time.sleep(0.4)
        t.dialog_click("Leave"); time.sleep(0.8)
        e = prof(api("list"), "Day shoot")
        check(t, "setup: Cancel, then Leave, closes the setup; what was not set up stays empty", t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')") and bool(e) and not e["hasOrder"] and not e["hasSettings"] and not e["hasAlignment"], e)
        t.dismiss()
        asked = open_new("Dusk shoot")
        tick("order"); tick("alignment")
        t.dialog_click("Set up now")
        t.wait(lambda: cs_open() and cfoot() == ["Cancel", "Skip this part", "Finish setup"], 15); time.sleep(0.8)
        hit("#csSetupFoot", "Finish setup")
        e2 = t.wait(lambda: t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')") and prof(api("list"), "Dusk shoot")["hasSettings"], 20)
        check(t, "setup: on the last step the button is Finish setup: it saves that part and closes", e2, prof(api("list"), "Dusk shoot"))
        # (gravação do dono, 2026-12-27: com câmeras diferentes das do perfil copiado, o aviso "The cameras changed since…"
        # tomava o lugar da pergunta e o roteiro nunca abria)
        t.dismiss()
        t.env["STILLPOINT_FAKE_CAMERAS"] = "6"
        t.restart_app()
        t.wait(lambda: t.js("() => document.querySelectorAll('li.camera:not(.rig-miss-row)').length") >= 6, 20); time.sleep(3)
        t.dismiss()
        asked = open_new("Mix shoot", [("order", "Base rig")])
        time.sleep(2.5)
        still = t.dialog_title()
        t.dialog_click("Later")
        warn = t.wait(lambda: (t.dialog_title() or "").startswith('The cameras changed since "Mix shoot"'), 8)
        check(t, "setup: when the copied part belongs to other cameras, the question still comes first; the warning about the cameras waits and shows after Later", asked and still == 'Set up "Mix shoot" now?' and bool(warn), (asked, still, t.dialog_title()))
        t.dismiss()
        # Vários ajustes em várias câmeras num pedido só (o que o Match automatically aplica): uma resposta e uma leitura
        # (gravação do dono, 2026-12-27: um pedido por ajuste travava o app com 235 câmeras)
        t.js("() => { const o = window.onCoreEvent; window.__bt = { res: [], reads: 0, iso: null }; window.onCoreEvent = (e) => { if (e.type === 'cameraSettingResult') window.__bt.res.push([e.camera, e.key, e.ok]); if (e.type === 'cameraSettings') { window.__bt.reads += 1; window.__bt.iso = e.cameras.map(c => [c.camera, c.settings.iso.value]); } return o(e); }; }")
        t.js("() => window.setCameraSettingsBatch('SL3_1|iso|100;T7_1|iso|800;SL3_2|iso|200')")
        got = t.wait(lambda: t.js("() => window.__bt.res.length > 0 && window.__bt.reads > 0"), 20); time.sleep(0.5)
        bt = t.js("() => window.__bt")
        iso = dict(bt["iso"] or [])
        check(t, "settings: different values for several cameras go in one request: one answer, one reading of the cameras, every value applied",
              got and bt["res"] == [["*", "*", True]] and bt["reads"] == 1 and [iso.get("SL3_1"), iso.get("T7_1"), iso.get("SL3_2")] == [100, 800, 200], bt)
        t.js("() => window.setCameraSettingsBatch('SL3_1|iso|400;T7_1|iso|400;SL3_2|iso|400')"); time.sleep(1.5)
    finally:
        t.dismiss()
        if _photos_was is None: t.env.pop("STILLPOINT_FAKE_PHOTOS", None)
        else: t.env["STILLPOINT_FAKE_PHOTOS"] = _photos_was
        t.env.pop("STILLPOINT_FAKE_FOCAL", None)
        for old in api("list")["profiles"]:
            api("delete", old["name"])
        api("none")


def scenario_rig_setup_undo(t, name, photos):
    line("\n== Rig profile, guided setup: undo and redo (owner, 2026-12-28)")
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    prof = lambda n: next((p for p in api("list")["profiles"] if p["name"] == n), None)
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    _photos_was = t.env.get("STILLPOINT_FAKE_PHOTOS")
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.dismiss()
        t.wait(lambda: t.js("() => document.querySelectorAll('li.camera:not(.rig-miss-row)').length") >= 4, 20)
        time.sleep(3)
        for old in api("list")["profiles"]:
            api("delete", old["name"])
        api("none")
        cams = lambda: t.js("() => [...document.querySelectorAll('#cameraList li[data-name]')].map(li => li.dataset.name).filter(Boolean)")
        frames = lambda: t.js("() => [...document.querySelectorAll('#orderGallery .carousel li')].map(li => (li.querySelector('.frame-sub, .sub, small') || li).textContent.trim())")
        gal = lambda: t.js("() => { const o = document.getElementById('orderOverlay'); return o.classList.contains('hidden') ? null : [...o.querySelectorAll('#orderGallery .carousel li')].map(li => li.title || li.getAttribute('aria-label') || li.textContent.trim()); }")
        where = lambda: t.js("""() => { const vis = (id) => !document.getElementById(id).classList.contains('hidden');
            const st = [...document.querySelectorAll(vis('orderOverlay') ? '#orderSteps .cs-step' : '#csSetupSteps .cs-step')].map(b => b.textContent + (b.classList.contains('on') ? '*' : ''));
            return (vis('orderOverlay') ? 'order' : vis('alModeOverlay') ? 'choice' : vis('camSettingsOverlay') ? 'settings' : 'closed') + ' ' + (vis('orderOverlay') || vis('camSettingsOverlay') ? st.join(',') : ''); }""")
        undo = lambda: (t.page.keyboard.press("Control+z"), time.sleep(1.2))
        redo = lambda: (t.page.keyboard.press("Control+Shift+z"), time.sleep(1.2))
        hit = lambda sel, label: (t.js("(a) => [...document.querySelectorAll(a[0] + ' button')].find(b => b.textContent === a[1]).click()", [sel, label]), time.sleep(0.4))
        def start(nm, untick=()):
            if not t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"):
                t.js("() => document.getElementById('rigProfileBtn').click()")
            t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-new')"), 5)
            t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
            t.page.fill("#promptInput", nm); time.sleep(0.2)
            t.js("() => document.getElementById('promptOk').click()")
            t.wait(lambda: (t.dialog_title() or "").startswith('Start "' + nm + '"'), 5)
            t.button("Create profile")
            t.wait(lambda: (t.dialog_title() or "") == 'Set up "' + nm + '" now?', 15)
            for part in untick:
                t.js("(p) => document.querySelector('#dialogOverlay .gs-card[data-part=' + p + '] input').click()", part)
            t.dialog_click("Set up now"); time.sleep(1.0)
        # (dono, 2026-12-28) sem perfil em uso, a linha "Current rig · No rig profile" aparece mas não se escolhe
        t.js("() => document.getElementById('rigProfileBtn').click()"); time.sleep(0.6)
        t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
        t.page.fill("#promptInput", "Probe"); time.sleep(0.2)
        t.js("() => document.getElementById('promptOk').click()")
        t.wait(lambda: (t.dialog_title() or "").startswith('Start "Probe"'), 5)
        np = t.js("() => [...document.querySelector('#dialogOverlay .rig-new-card select').options].map(o => [o.value, o.textContent, o.disabled, o.dataset.tag || ''])")
        check(t, "new-from: with no rig profile in use, the list has no line for the current rig", np == [["", "From scratch", False, ""]], np)
        t.dialog_click("Cancel"); time.sleep(0.4); t.page.keyboard.press("Escape"); time.sleep(0.4)
        start("Night shoot")
        # (a) no começo do roteiro o ⌘Z não desfaz o que veio antes (a criação do perfil)
        undo()
        check(t, "setup undo: at the start of the setup, ⌘Z does not go back past it (the new profile stays)", where() == "order 1 Camera order*,2,3" and bool(prof("Night shoot")), (where(), prof("Night shoot")))
        hit("#orderSetupFoot", "Take the photos")
        t.wait(lambda: t.js("() => document.querySelectorAll('#orderGallery .carousel li').length") >= 4, 40); time.sleep(1.5)
        order0 = cams()
        names = lambda: t.js("() => window.__gsNames ? window.__gsNames() : null")
        shown = lambda: t.js("() => [...document.querySelectorAll('#orderGallery .carousel li')].map(li => li.title)")
        first = shown()
        t.js("() => document.querySelector('#orderGallery .carousel li').click()"); time.sleep(0.3)
        t.js("() => [...document.querySelectorAll('#orderGallery .gallery-actions button')].find(b => /Move later/.test(b.textContent)).click()"); time.sleep(0.6)
        moved = shown()
        check(t, "setup undo: (setting) a photo moved one place later in the Camera order step", moved != first and sorted(moved) == sorted(first), (first, moved))
        hit("#orderSetupFoot", "Camera settings →")
        t.wait(lambda: where().startswith("settings") and (prof("Night shoot") or {}).get("hasOrder"), 20); time.sleep(1.0)
        order1 = cams()
        a = (where(), order1 != order0)
        # (b) ⌘Z do avanço: volta para a etapa 1, as câmeras na ordem de antes, as fotos como estavam, a parte fora do perfil
        undo()
        b = (where(), cams() == order0, shown() == moved, prof("Night shoot")["hasOrder"])
        check(t, "setup undo: ⌘Z after 'Camera settings →' goes back to step 1: the cameras in the order of before, the photos as they were when advancing, and the camera order out of the profile",
              a == ("settings 1 ✓,2 Camera settings*,3", True) and b == ("order 1 Camera order*,2,3", True, True, False), (a, b))
        # (c) ⇧⌘Z: de volta à etapa 2, a ordem nova nas câmeras e no perfil
        redo()
        ok = t.wait(lambda: where() == "settings 1 ✓,2 Camera settings*,3" and cams() == order1 and prof("Night shoot")["hasOrder"], 15)
        check(t, "setup undo: ⇧⌘Z goes forward again to step 2, with the new order on the cameras and in the profile", ok, (where(), cams(), order1))
        # (d) dois ⌘Z: o avanço e depois a foto arrastada; dois ⇧⌘Z refazem os dois
        undo(); undo()
        d1 = (where(), shown() == first)
        redo(); time.sleep(0.3)
        d2 = (where(), shown() == moved)
        redo()
        d3 = t.wait(lambda: where() == "settings 1 ✓,2 Camera settings*,3" and cams() == order1, 15)
        check(t, "setup undo: a second ⌘Z undoes the photo moved in step 1, and two ⇧⌘Z redo the move and the advance", d1 == ("order 1 Camera order*,2,3", True) and d2 == ("order 1 Camera order*,2,3", True) and d3, (d1, d2, where()))
        time.sleep(1.0)
        # (e) um ajuste na etapa 2: ⌘Z desfaz o ajuste e fica na etapa; outro ⌘Z volta à etapa 1; ⇧⌘Z duas vezes refaz tudo
        iso = lambda: t.js("() => { const s = document.querySelector('#csBody tr[data-cam] select'); return s ? s.value : null; }")
        iso0 = iso()
        t.js("() => { const s = document.querySelector('#csBody tr[data-cam] select'); const o = [...s.options].find(x => x.value !== s.value && !x.disabled); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); }")
        t.wait(lambda: iso() != iso0, 10); time.sleep(1.5)
        iso1 = iso()
        undo(); t.wait(lambda: iso() == iso0, 10)
        e1 = (where(), iso() == iso0)
        undo()
        e2 = where()
        redo(); t.wait(lambda: where().startswith("settings"), 10)
        redo(); e3 = t.wait(lambda: iso() == iso1, 10)
        check(t, "setup undo: in step 2, ⌘Z undoes a camera setting and stays there; the next ⌘Z goes back to step 1; ⇧⌘Z twice brings back step 2 and the setting",
              iso1 != iso0 and e1 == ("settings 1 ✓,2 Camera settings*,3", True) and e2 == "order 1 Camera order*,2,3" and e3 and where() == "settings 1 ✓,2 Camera settings*,3", (iso0, iso1, e1, e2, where()))
        time.sleep(1.0)
        # (f) o botão de voltar e o Skip são passos do ⌘Z
        hit("#csSetupFoot", "← Camera order"); time.sleep(0.6)
        f1 = where(); undo(); f2 = where(); redo(); f3 = where(); undo(); time.sleep(0.5)
        hit("#csSetupFoot", "Skip this part"); t.wait(lambda: where().startswith("choice"), 10)
        f4 = (where(), prof("Night shoot")["hasSettings"]); undo(); f5 = where(); redo(); t.wait(lambda: where().startswith("choice"), 10); f6 = where()
        check(t, "setup undo: '← Camera order' and Skip this part are steps of ⌘Z too (undo returns, redo goes again)",
              f1 == "order 1 Camera order*,2,3" and f2 == "settings 1 ✓,2 Camera settings*,3" and f3 == "order 1 Camera order*,2,3" and f4 == ("choice 1 ✓,2,3 Camera alignment*", False)
              and f5 == "settings 1 ✓,2 Camera settings*,3" and f6.startswith("choice"), (f1, f2, f3, f4, f5, f6))
        undo(); time.sleep(0.5)
        # (g) 'Camera alignment →' grava os ajustes; ⌘Z tira do perfil e volta; ⇧⌘Z grava de novo
        hit("#csSetupFoot", "Camera alignment →"); t.wait(lambda: where().startswith("choice") and prof("Night shoot")["hasSettings"], 15)
        undo(); g1 = (where(), prof("Night shoot")["hasSettings"])
        redo(); g2 = t.wait(lambda: where().startswith("choice") and prof("Night shoot")["hasSettings"], 15)
        check(t, "setup undo: ⌘Z after 'Camera alignment →' takes the camera settings out of the profile and goes back to step 2; ⇧⌘Z saves them again", g1 == ("settings 1 ✓,2 Camera settings*,3", False) and g2, (g1, where()))
        # (h) sair: ⌘Z reabre onde estava; ⇧⌘Z fecha de novo
        undo(); time.sleep(0.5)
        hit("#csSetupFoot", "Cancel"); time.sleep(0.3)
        text = t.js("() => document.getElementById('dialogText').textContent")
        t.dialog_click("Leave"); time.sleep(0.8)
        h1 = where(); undo(); h2 = where(); redo(); h3 = where()
        check(t, "setup undo: after Leave, ⌘Z opens the setup again where it was, and ⇧⌘Z closes it again (the question says so)", h1.startswith("closed") and h2 == "settings 1 ✓,2 Camera settings*,3" and h3.startswith("closed") and "\u2318Z opens the setup again" in text, (h1, h2, h3, text))
        undo(); time.sleep(0.5)
        # (i) terminar numa etapa só e desfazer
        hit("#csSetupFoot", "Cancel"); time.sleep(0.3); t.dialog_click("Leave"); time.sleep(0.8)
        t.dismiss()
        start("Day shoot", untick=("order", "alignment"))
        t.wait(lambda: where() == "settings 1 Camera settings*", 15); time.sleep(0.8)
        hit("#csSetupFoot", "Finish setup")
        t.wait(lambda: where().startswith("closed") and prof("Day shoot")["hasSettings"], 15)
        undo(); i1 = (where(), prof("Day shoot")["hasSettings"])
        redo(); i2 = t.wait(lambda: where().startswith("closed") and prof("Day shoot")["hasSettings"], 15)
        check(t, "setup undo: ⌘Z after Finish setup opens the last step again with that part out of the profile; ⇧⌘Z finishes again", i1 == ("settings 1 Camera settings*", False) and i2, (i1, where()))
        t.dismiss()
        # (j) fora do roteiro: desfazer uma câmera movida com o Camera settings aberto faz a linha dela piscar
        api("none"); time.sleep(0.5)
        o0 = cams()
        t.js("() => document.getElementById('camSettingsBtn').click()"); time.sleep(2.5)
        rows0 = t.js("() => [...document.querySelectorAll('#csBody tr[data-cam]')].map(r => r.dataset.cam)")
        # um movimento registrado: o botão de descer da primeira câmera da lista
        t.js("() => document.getElementById('csDone').click()"); time.sleep(0.5)
        mv = t.js("() => { const li = [...document.querySelectorAll('#cameraList li[data-name]')].filter(x => x.dataset.name)[1]; const b = [...li.querySelectorAll('button')].find(x => /Move up/i.test((x.getAttribute('aria-label') || '') + (x.title || '') + (x.dataset.itip || '') + (x.dataset.tip || ''))); if (b) b.click(); return !!b; }"); time.sleep(1.0)
        o1 = cams()
        t.js("() => document.getElementById('camSettingsBtn').click()"); time.sleep(2.5)
        undo(); time.sleep(0.2)
        flq = "() => [[...document.querySelectorAll('#csBody tr.flash-move')].map(r => r.dataset.cam), [...document.querySelectorAll('#csBody tr[data-cam]')].map(r => r.dataset.cam)]"
        fl = t.js(flq)
        time.sleep(1.5)
        redo(); time.sleep(0.2)
        fl2 = t.js(flq)
        # (a que pisca é a câmera que a pessoa moveu, no desfazer e no refazer: antes piscava sempre a mesma linha)
        check(t, "undo: with Camera settings open, undoing or redoing a camera move reorders the table, with no blinking rows there (the owner asked to take them out)",
              mv and o1 != rows0 and fl == [[], rows0] and fl2 == [[], o1], (mv, rows0, o1, fl, fl2))
        undo(); time.sleep(1.2)
        t.js("() => document.getElementById('csDone').click()"); time.sleep(0.5)
        # (k) Close profile, ao lado de PROFILES (dono, 2026-12-28): fica sem perfil; ⌘Z traz de volta
        api("use", "Day shoot"); t.js("() => window.onCoreEvent({ type: 'rigProfilesChanged' })"); time.sleep(1.0)
        t.js("() => document.getElementById('rigProfileBtn').click()"); time.sleep(0.6)
        cb = t.js("() => { const b = document.querySelector('.rig-profile-menu .rig-prof-close'), l = b && b.parentElement; return b ? [b.textContent, l.firstChild.textContent, Math.abs(b.getBoundingClientRect().top - l.getBoundingClientRect().top) < 12] : null; }")
        t.js("() => document.querySelector('.rig-profile-menu .rig-prof-close').click()"); time.sleep(1.0)
        k1 = (api("list")["current"], t.dialog_title(), t.js("() => !!document.querySelector('.rig-profile-menu')"))
        undo(); k2 = api("list")["current"]; redo(); k3 = api("list")["current"]
        t.js("() => document.getElementById('rigProfileBtn').click()"); time.sleep(0.6)
        k4 = t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-close')")
        t.page.keyboard.press("Escape"); time.sleep(0.3)
        check(t, "rig profile: 'Close profile' beside PROFILES closes the profile in use (no profile in use, menu closed); ⌘Z brings it back, ⇧⌘Z closes again; with no profile in use the button is not there",
              cb == ["Close profile", "Profiles", True] and k1 == ("", False, False) and k2 == "Day shoot" and k3 == "" and not k4, (cb, k1, k2, k3, k4))
    finally:
        t.dismiss()
        if _photos_was is None: t.env.pop("STILLPOINT_FAKE_PHOTOS", None)
        else: t.env["STILLPOINT_FAKE_PHOTOS"] = _photos_was
        for old in api("list")["profiles"]:
            api("delete", old["name"])
        api("none")


def scenario_work_progress(t, name, photos):
    """Operações longas com muitas câmeras (P1 + W1, 2026-12-01): círculo e feitas/total no alto e no Camera settings."""
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "40"
    t.env["STILLPOINT_FAKE_SLOW_SETTINGS"] = "60"
    try:
        t.restart_app()
        t.dismiss()
        time.sleep(4)
        t.dismiss()
        shown = lambda id_: not t.js("(id) => document.getElementById(id).classList.contains('hidden')", id_)
        t.js("() => window.readCameraSettings()")
        t.wait(lambda: shown("workStatus"), 10)
        d = t.js("() => [document.querySelector('#workStatus .work-count').textContent, document.getElementById('status').classList.contains('hidden'), document.getElementById('workStatus').dataset.itip]")
        check(t, "work progress: reading many cameras shows the spinning circle and done/total in place of the status, with a summary in the tip",
              "/40" in d[0] and d[1] and d[2].startswith("Reading the settings of each camera."), d)
        t.wait(lambda: not shown("workStatus"), 20)
        check(t, "... when it ends, the status comes back", not shown("workStatus") and shown("status"))
        # Pedidos de leitura não se acumulam: cinco pedidos seguidos = uma leitura (o loop do Camera settings, 2026-12-02)
        t.js("() => { window.__reads = 0; window.__was = false; window.__rt = setInterval(() => { const on = !document.getElementById('workStatus').classList.contains('hidden'); if (on && !window.__was) window.__reads++; window.__was = on; }, 30); }")
        t.js("() => { for (let i = 0; i < 5; i++) window.readCameraSettings(); }")
        time.sleep(8)
        reads = t.js("() => { clearInterval(window.__rt); return window.__reads; }")
        check(t, "... five read requests in a row make one reading, not five", reads == 1, reads)
        # Enquanto lê (fora do Camera settings), o que mexe com as câmeras fica bloqueado (decisão do dono, 2026-12-02)
        t.js("() => window.readCameraSettings()")
        t.wait(lambda: t.js("() => document.body.classList.contains('cams-reading')"), 10)
        t.page.click("#camSettingsBtn", force=True); time.sleep(0.4)
        blocked = t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden')")
        box = t.page.locator("#shootBtn").bounding_box()
        t.page.mouse.move(box["x"] + 20, box["y"] + 10); time.sleep(0.4)
        tip = t.js("() => { const b = document.querySelector('.itip'); return b && !b.classList.contains('hidden') ? b.textContent : ''; }")
        t.page.mouse.move(5, 400)
        list_locked = t.js("() => { const li = document.querySelector('#cameraList > li'); return !!li && getComputedStyle(li).pointerEvents === 'none'; }")
        t.wait(lambda: not t.js("() => document.body.classList.contains('cams-reading')"), 20)
        check(t, "... while the cameras are read, Camera settings (and the other camera areas) stay locked until it ends", blocked)
        check(t, "... and the buttons of the Cameras list too", list_locked, list_locked)
        check(t, "... the mouse over a locked area shows that it waits for the reading", tip.startswith("Reading the cameras."), tip)
        check(t, "... when the reading ends the covers go away", not t.js("() => !!document.querySelector('.cams-lock-cover')"))
        # Cancel da leitura na tela principal (M1): a etiqueta "N not read" fica no lugar do indicador
        t.js("() => window.readCameraSettings()")
        t.wait(lambda: not t.js("() => document.getElementById('workCancel').classList.contains('hidden')"), 10)
        t.page.click("#workCancel")
        t.wait(lambda: not t.js("() => document.getElementById('notReadStatus').classList.contains('hidden')"), 10)
        m = t.js("() => [document.getElementById('notReadStatus').textContent, document.body.classList.contains('cams-reading'), document.getElementById('status').classList.contains('hidden'), document.getElementById('workCancel').classList.contains('hidden')]")
        check(t, "... Cancel next to the top indicator stops the reading: 'N of M cameras read' (amber) takes its place and the areas unlock",
              re.match(r"\d+ of 40 cameras read$", m[0]) is not None and not m[1] and m[2] and m[3], m)
        t.js("() => window.readCameraSettings()")
        t.wait(lambda: t.js("() => document.getElementById('notReadStatus').classList.contains('hidden') && !document.getElementById('status').classList.contains('hidden')"), 20)
        check(t, "... a full reading afterwards brings the status back", not t.js("() => document.getElementById('status').classList.contains('hidden')"))
        # Com mais de 20 câmeras, abrir o Camera settings não lê de novo: usa a leitura feita
        t.js("() => document.getElementById('camSettingsBtn').click()")
        time.sleep(2)
        check(t, "... with more than 20 cameras, opening Camera settings uses the reading already made", not shown("csWork"))
        t.js("() => document.getElementById('csRead').click()")
        t.wait(lambda: shown("csWork"), 10)
        unread = t.js("() => document.querySelectorAll('#csBody tr.cs-unread').length")
        check(t, "... in Camera settings the same indicator sits next to the title and the cameras not read yet are faded", shown("csWork"), unread)
        t.wait(lambda: not shown("csWork"), 20)
        # Cancel ao lado do indicador (X1): as câmeras não lidas ficam com Not read e um traço (U2)
        t.js("() => document.getElementById('csRead').click()")
        t.wait(lambda: not t.js("() => document.getElementById('csReadCancel').classList.contains('hidden')"), 10)
        time.sleep(0.6)
        t.js("() => document.getElementById('csReadCancel').click()")
        t.wait(lambda: not t.js("() => document.getElementById('csNotRead').classList.contains('hidden')"), 10)
        d = t.js("() => [document.getElementById('csNotRead').textContent, document.querySelectorAll('#csBody tr.not-read').length, document.querySelectorAll('#csBody tr.not-read .cs-not-read').length, document.querySelectorAll('#csBody tr.not-read select').length]")
        check(t, "... Cancel stops the reading: the cameras not read show Not read and no values, and the count is at the top",
              d[1] > 0 and d[1] == d[2] and d[3] == 0 and d[0] == str(d[1]) + " not read", d)
        # Depois do Cancel com câmeras não lidas: só Read again e Done; Done pergunta antes (decisão do dono, 2026-12-03)
        t.page.click("#csTest", force=True); time.sleep(0.5)
        test_blocked = not t.dialog_title() and t.js("() => document.getElementById('csTest').textContent.trim() === 'Test shot'")
        t.page.click("#csDone"); t.wait(lambda: t.dialog_title(), 5)
        title = t.dialog_title()
        t.dialog_click("Read again")
        t.wait(lambda: shown("csWork"), 10)
        t.page.click("#csTest", force=True); time.sleep(0.4)
        during = t.js("() => document.getElementById('camSettingsOverlay').classList.contains('cs-reading') && document.getElementById('csTest').textContent.trim() === 'Test shot'")
        t.page.click("#csReadCancel")
        t.wait(lambda: not t.js("() => document.getElementById('csNotRead').classList.contains('hidden')"), 10)
        check(t, "... while reading only Cancel and Done work; after a Cancel only Read again and Done; Done asks 'Not every camera was read'",
              test_blocked and during and title == "Not every camera was read", (test_blocked, during, title))
        t.js("() => document.getElementById('csRead').click()")
        gone_tags = t.js("() => document.querySelectorAll('#csBody .cs-not-read').length === 0 && document.getElementById('csNotRead').classList.contains('hidden')")
        check(t, "... a click on Read again takes the Not read marks off at once", gone_tags)
        # As câmeras lidas já aparecem durante a leitura, e as que faltam não voltam a mostrar Not read
        t.wait(lambda: shown("csWork"), 10)
        time.sleep(1.2)
        mid = t.js("() => [document.querySelectorAll('#csBody tr[data-cam]:not(.not-read)').length, document.querySelectorAll('#csBody .cs-not-read').length]")
        check(t, "... during the reading, each camera read already shows its settings (no Not read marks meanwhile)", mid[0] >= 2 and mid[1] == 0, mid)
        t.wait(lambda: t.js("() => !document.querySelector('#csBody tr.not-read') && document.getElementById('csNotRead').classList.contains('hidden')"), 30)
        check(t, "... Read again reads every camera and the marks go away", not t.js("() => !!document.querySelector('#csBody tr.not-read')"))
        # Com mais de 20 câmeras a janela não relê sozinha (decisão C, 2026-12-02)
        time.sleep(8)
        check(t, "... with more than 20 cameras the window does not read again by itself", not shown("csWork"))
        t.js("() => document.getElementById('csRead').click()")
        t.wait(lambda: shown("csWork"), 10)
        off = t.js("() => document.getElementById('csRead').disabled")
        t.wait(lambda: not shown("csWork"), 20)
        time.sleep(0.5)
        check(t, "... 'Read again' is off while the cameras are being read, and on again after", off and not t.js("() => document.getElementById('csRead').disabled"), off)
        t.page.keyboard.press("Escape"); time.sleep(0.5)
        mixed = t.js("() => [...document.querySelectorAll('#logList li')].map(li => [li.className, li.textContent]).filter(x => /Mixed ratios|mixed ratios/.test(x[1]))")
        plain = [m for m in mixed if "tech" not in m[0]]
        check(t, "... the mixed ratios warnings make one line in the Activity; each session is in the technical details",
              len(plain) <= 1 and all(("session" in m[1]) for m in mixed), mixed)
        # Reorder cameras: Cancel enquanto recebe as fotos para as câmeras (retorno do dono, 2026-12-03)
        t.dismiss()
        t.js("() => document.getElementById('orderBtn').click()")
        t.wait(lambda: "photos" in (t.js("() => document.getElementById('status').textContent") or "").lower(), 20)
        t.wait(lambda: "receiving" in (t.js("() => document.querySelector('#orderOverlay') ? document.querySelector('#orderOverlay').innerText : ''") or "").lower(), 8)
        t.js("() => document.getElementById('orderCancel').click()")
        stopped = t.wait(lambda: "photos" not in (t.js("() => document.getElementById('status').textContent") or "").lower(), 4)
        check(t, "... Cancel in Reorder cameras stops the cameras, also while the photos are being received", stopped, t.js("() => document.getElementById('status').textContent"))
        # (o Activity não chama isso de bullet time cancelado nem parado; bug do dono, 2026-12-11)
        time.sleep(4)
        bt = t.js("() => [...document.querySelectorAll('#logList li')].map(li => li.textContent).filter(x => /Bullet time (cancelled|stopped)|session stopped/.test(x))")
        check(t, "... and the Activity does not say that a bullet time was cancelled", not bt, bt)
        t.page.set_viewport_size({"width": 760, "height": 800}); time.sleep(1)
        icon = t.js("() => [getComputedStyle(document.querySelector('#liveBtn .lv-icon')).display, getComputedStyle(document.querySelector('#liveBtn .lv-full')).display]")
        check(t, "... in a narrow window Live view shows only its icon", icon == ["block", "none"], icon)
    finally:
        t.page.set_viewport_size({"width": 1440, "height": 900})
        t.env.pop("STILLPOINT_FAKE_SLOW_SETTINGS", None)
        t.restart_app()
        t.dismiss()

def scenario_rig_setup_cameras(t, name, photos):
    """Perfil novo com parte copiada de um perfil salvo com outras câmeras (alternativa A + W2, dono 2026-12-29): a
    pergunta traz a parte marcada, com as etiquetas; a etapa Cameras são as telas do Update profile dentro do roteiro."""
    line("\n== 33b. New profile from a profile with other cameras: the Cameras step in the setup")
    t.dismiss()
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    undo = lambda: (t.page.keyboard.press("Control+z"), time.sleep(2.0))
    redo = lambda: (t.page.keyboard.press("Control+Shift+z"), time.sleep(2.0))
    for f in ("stillpoint-rig.json", "stillpoint-rig-hidden.txt", "stillpoint-rig-profile.txt"):
        try:
            os.remove(os.path.join(t.project, f))
        except OSError:
            pass
    for old in api("list")["profiles"]:
        api("delete", old["name"])
    _was = {k: t.env.get(k) for k in ("STILLPOINT_FAKE_CAMERAS", "STILLPOINT_FAKE_RIG_DEMO", "STILLPOINT_FAKE_PHOTOS")}
    t.env["STILLPOINT_FAKE_CAMERAS"] = "60"; t.env["STILLPOINT_FAKE_RIG_DEMO"] = "2"; t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    try:
        t.restart_app()
        t.wait(lambda: (t.dialog_title() or "").startswith("The cameras changed"), 60)
        t.dialog_click("Apply"); time.sleep(3); t.dismiss()
        t.page.click("#rigProfileBtn"); time.sleep(0.6)
        t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
        t.page.fill("#promptInput", "Dusk shoot"); time.sleep(0.2)
        t.js("() => document.getElementById('promptOk').click()"); time.sleep(0.8)
        # (ordem e ajustes copiados do perfil com outras câmeras: a etapa Cameras vem uma vez só e o Camera settings continua no roteiro)
        t.js("() => { [...document.querySelectorAll('#dialogOverlay .rig-new-card select')].slice(0, 2).forEach((s) => { s.value = '@current'; s.dispatchEvent(new Event('change')); }); }"); time.sleep(0.4)
        t.button("Create profile")
        t.wait(lambda: (t.dialog_title() or "").startswith("Set up"), 20); time.sleep(0.5)
        q = t.js("""() => { const d = document.querySelector('#dialogOverlay .dialog');
          return { tags: [...d.querySelectorAll('.gs-tags .rig-tag')].map(x => x.textContent),
            cards: [...d.querySelectorAll('.gs-card')].map(c => [c.dataset.part, c.querySelector('input').checked, c.classList.contains('other'), [...c.querySelectorAll('.rig-tag')].map(x => x.textContent).join(), c.querySelector('.gs-num').textContent]) }; }""")
        check(t, "setup cameras: the question shows the tags of the profile with other cameras, and the copied part comes checked, in amber, with 'Other cameras', as step 1",
              q["tags"] == ["\u201cTest Rig\u201d has other cameras", "2 not connected"]
              and q["cards"] == [["order", True, True, "Other cameras", "Step 1"], ["settings", True, True, "Other cameras", "Step 2"], ["alignment", True, False, "", "Step 3"]], q)
        before = prof_count = lambda: next((p["cameras"] for p in api("list")["profiles"] if p["name"] == "Dusk shoot"), None)
        n0 = prof_count()
        t.dialog_click("Set up now"); time.sleep(2.0)
        s1 = t.js("""() => { const o = document.getElementById('orderOverlay'); const on = o.querySelector('#orderSteps .cs-step.on');
          return [!o.classList.contains('hidden'), o.querySelector('h3').textContent, on ? on.textContent : '', [...o.querySelectorAll('#orderSteps .cs-step')].map(b => b.textContent).join('|'), document.getElementById('orderSave').textContent]; }""")
        check(t, "setup cameras: step 1 opens on the Camera positions screen of Update profile, with the title and the steps of the setup ('1 Cameras › Positions')",
              s1 == [True, "Set up the rig profile \u201cDusk shoot\u201d", "1 Cameras\u203aPositions", "1 Cameras\u203aPositions|2|3", "Changes \u2192"], s1)
        # (com as fotos: elas valem depois no Camera settings e no alinhamento; dono, 2026-12-29)
        t.js("() => document.getElementById('orderRetake').click()")
        t.wait(lambda: t.js("() => { const b = document.getElementById('orderRetake'); return b.textContent === 'Take new photos' && !b.disabled; }"), 120); time.sleep(1.0)
        t.js("() => document.getElementById('orderSave').click()"); time.sleep(1.0)
        t.wait(lambda: t.js("() => !!document.querySelector('#rigUpdBody .zw-change')") and t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')"), 20); time.sleep(0.5)
        s2q = """() => { const u = document.getElementById('rigUpdOverlay'); const on = u.querySelector('#rigUpdSteps .cs-step.on');
          return [!u.classList.contains('hidden'), document.getElementById('rigUpdTitle').textContent, on ? on.textContent : '', [...u.querySelectorAll('#rigUpdFoot button')].map(b => b.textContent)]; }"""
        s2 = t.js(s2q)
        check(t, "setup cameras: then the Changes screen, as '1 Cameras › Changes'; the footer goes back to Camera positions, skips, or goes on to the next step of the setup",
              s2 == [True, "Set up the rig profile \u201cDusk shoot\u201d", "1 Cameras\u203aChanges", ["Cancel", "\u2190 Camera positions", "Skip this part", "Camera settings \u2192"]], s2)
        t.js("() => [...document.querySelectorAll('#rigUpdFoot button')].find(b => b.textContent === 'Camera settings \u2192').click()")
        t.wait(lambda: t.js("() => !document.getElementById('camSettingsOverlay').classList.contains('hidden') && document.getElementById('rigUpdOverlay').classList.contains('hidden')"), 25); time.sleep(1.0)
        s3q = "() => [document.getElementById('rigUpdOverlay').classList.contains('hidden'), !document.getElementById('camSettingsOverlay').classList.contains('hidden'), [...document.querySelectorAll('#csSetupSteps .cs-step')].map(b => b.textContent).join('|'), [...document.querySelectorAll('#csSetupFoot button')].map(b => b.textContent)]"
        s3 = t.js(s3q); n1 = prof_count()
        check(t, "setup cameras: going on updates the profile to the cameras connected (the cameras not connected leave it) and opens the next step; step 1 shows as done and there is no button back to it",
              s3 == [True, True, "1 \u2713|2 Camera settings|3", ["Cancel", "Skip this part", "Camera alignment \u2192"]] and n0 == 62 and n1 == 60, (s3, n0, n1))
        ph = t.js("() => { const b = document.getElementById('csTestBox'); return [!b.classList.contains('hidden'), b.classList.contains('has-photos'), b.classList.contains('collapsed'), b.querySelectorAll('.frame-img, .film img, img').length > 0]; }")
        check(t, "setup cameras: the photos taken in the Positions screen come to Camera settings as the Test shot photos, folded, with no new shot",
              ph[0] and ph[1] and ph[2], ph)
        undo(); time.sleep(1.5)
        u1 = t.js(s2q); n2 = prof_count()
        redo(); time.sleep(1.5)
        u2 = t.js(s3q); n3 = prof_count()
        check(t, "setup cameras: \u2318Z undoes the update (the profile is the one of before) and reopens the Changes screen inside the setup; \u21e7\u2318Z updates again and returns to the next step",
              u1 == s2 and n2 == 62 and u2 == s3 and n3 == 60, (u1, n2, u2, n3))
        # etapa do alinhamento: as fotos da etapa 1 servem, e a faixa do Test shot não aparece no Camera settings de fundo
        t.js("() => [...document.querySelectorAll('#csSetupFoot button')].find(b => b.textContent === 'Camera alignment →').click()")
        t.wait(lambda: t.js("() => !!document.querySelector('#alModeOverlay:not(.hidden) .al-mode-actions')"), 25); time.sleep(0.6)
        al3 = t.js("() => [[...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].map(b => b.textContent), getComputedStyle(document.getElementById('csTestBox')).display]")
        check(t, "setup cameras: the alignment step offers 'Use the photos of step 1' (the ones of the Cameras step), and the Test shot strip is not shown in the Camera settings behind it",
              al3 == [["Cancel", "Skip this part", "Use the photos of step 1", "Fire"], "none"], al3)
        t.js("() => [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].find(b => b.textContent === 'Cancel').click()"); time.sleep(1.5)
        t.js("() => [...document.querySelectorAll('#csSetupFoot button')].find(b => b.textContent === 'Cancel').click()"); time.sleep(0.4)
        t.dialog_click("Leave"); time.sleep(2.5)
        check(t, "setup cameras: Cancel, Leave closes the setup, and the old warning about other cameras does not come up (the profile was updated)",
              t.js("() => document.getElementById('camSettingsOverlay').classList.contains('hidden') && document.getElementById('rigUpdOverlay').classList.contains('hidden')") and not t.dialog_title(), t.dialog_title())
    finally:
        t.dismiss()
        for k, v in _was.items():
            if v is None: t.env.pop(k, None)
            else: t.env[k] = v
        for old in api("list")["profiles"]:
            api("delete", old["name"])
        api("none")
        for f in ("stillpoint-rig.json", "stillpoint-rig-hidden.txt", "stillpoint-rig-profile.txt"):
            try:
                os.remove(os.path.join(t.project, f))
            except OSError:
                pass
        t.restart_app(); t.dismiss()


def scenario_rig_update(t, name, photos):
    """Update profile (N3 + S3a, 2026-12-04): o Rig profile passa a ser o das câmeras ligadas, em três passos."""
    line("\n== 33. Update profile: the rig profile becomes the cameras connected")
    t.dismiss()
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    foot = lambda: t.js("() => [...document.querySelectorAll('#rigUpdFoot button')].map(b => [b.textContent, b.disabled])")
    # (espera o botão aparecer: com a máquina de testes lenta, ele chegava depois da tentativa)
    # (Replace / Save as new profile… ficam na última etapa: havendo a etapa do alinhamento, passa por ela)
    def press(label):
        # (com a etapa 3 do alinhamento, gravar sem alinhar é: Alignment → Skip alignment → o botão na janela de aviso)
        has = lambda l: t.js("(l) => [...document.querySelectorAll('#rigUpdFoot button, #alModeOverlay:not(.hidden) .al-mode-actions button')].some(b => b.textContent === l)", l)
        hit = lambda l: t.js("(l) => [...document.querySelectorAll('#rigUpdFoot button, #alModeOverlay:not(.hidden) .al-mode-actions button')].find(b => b.textContent === l).click()", l)
        if not has(label) and has("Alignment →"): hit("Alignment →"); time.sleep(0.5)
        if not has(label) and has("Skip alignment"):
            hit("Skip alignment"); time.sleep(0.4)
            t.dialog_click(label); time.sleep(0.3)
            return
        t.wait(lambda: has(label), 8, 0.1)
        hit(label)
    def gostep(n):
        # (2026-12-18: as etapas do alto são só indicação; anda-se pelos botões do rodapé, uma tela de cada vez)
        for _ in range(4):
            cur = t.js("""() => { if (!document.getElementById('orderOverlay').classList.contains('hidden')) return 1;
                const b = document.querySelector('#rigUpdSteps .cs-step.on'); return b ? +b.dataset.s : 0; }""")
            if cur == n or not cur: break
            lab = {1: None, 2: "← Camera positions" if n < 2 else "Alignment →", 3: "← Changes"}[cur]
            t.js("""(l) => { if (!l) { document.getElementById('orderSave').click(); return; }
                const c = [...document.querySelectorAll('#alModeOverlay:not(.hidden) .al-mode-actions button')].find(b => b.textContent === 'Cancel');
                if (l === '← Changes' && c) { c.click(); return; }
                const b = [...document.querySelectorAll('#rigUpdFoot button')].find(b => b.textContent === l); if (b) b.click(); }""", lab)
            time.sleep(0.6)
    hdr = lambda: t.js("() => [...document.querySelectorAll('#rigUpdSteps .cs-step')].map(b => [b.dataset.full, b.classList.contains('on')])")
    hdr_text = lambda: t.js("() => [...document.querySelectorAll('#rigUpdSteps .cs-step')].map(b => b.textContent)")
    step = lambda: t.js("() => +document.getElementById('rigUpdBody').dataset.step")  # (0 = as mudanças, 2 = o alinhamento, 3 = o nome)
    summary = lambda: t.js("() => [...document.querySelectorAll('.pu-list div')].map(d => d.children[0].textContent + '=' + d.children[1].textContent)")
    for f in ("stillpoint-rig.json", "stillpoint-rig-hidden.txt", "stillpoint-rig-profile.txt"):
        try:
            os.remove(os.path.join(t.project, f))
        except OSError:
            pass
    for n in ("Test Rig", "Test Rig 2"):
        api("delete", n)
    t.env["STILLPOINT_FAKE_CAMERAS"] = "60"
    t.env["STILLPOINT_FAKE_RIG_DEMO"] = "2"
    _photos_was = t.env.get("STILLPOINT_FAKE_PHOTOS")
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"  # (a cena da haste: a etapa 3 alinha de verdade)
    try:
        t.restart_app()
        t.wait(lambda: (t.dialog_title() or "").startswith("The cameras changed"), 60)
        t.dialog_click("Apply")
        time.sleep(3)
        t.dismiss()
        # Aviso "This project already has an alignment": cada grupo abre a própria lista pela seta à esquerda (dono, 2026-12-08)
        t.js("() => document.getElementById('alignBtn').click()"); time.sleep(1.0)
        ga = t.js("() => [...document.querySelectorAll('#dialogOverlay .al-ask-row')].map(r => [r.children[1].textContent, r.classList.contains('many'), !r.querySelector('.al-ask-chev').classList.contains('none')])")
        check(t, "align notice: one row per kind of change, each with its own arrow when it has more than 5 cameras", len(ga) >= 2 and all(g[1] == g[2] for g in ga) and any(g[1] for g in ga), ga)
        op = t.js("""() => { const rows = [...document.querySelectorAll('#dialogOverlay .al-ask-row.many')]; const r = rows[0]; r.querySelector('.al-ask-chev').click();
          const others = rows.slice(1).every(o => !o.classList.contains('open') && o.querySelector('.al-ask-names').textContent.includes('more'));
          return [r.classList.contains('open'), !r.querySelector('.al-ask-names').textContent.includes('more'), others, !document.querySelector('#dialogOverlay .al-ask-toggle')]; }""")
        check(t, "align notice: the arrow opens only its own group (the full list), the others stay short; no button for all", op == [True, True, True, True], op)
        time.sleep(0.4)
        fit = t.js("() => { const d = document.querySelector('#dialogOverlay .dialog').getBoundingClientRect(); const r = document.querySelector('#dialogOverlay .al-ask-rows'); return [d.top >= 0 && d.bottom <= innerHeight, r.scrollHeight <= r.clientHeight + 1 || getComputedStyle(r).overflowY === 'auto']; }")
        check(t, "align notice: with a group open, the window stays inside the screen and the list scrolls", fit == [True, True], fit)
        t.shot("align-notice-groups")
        t.js("() => document.querySelector('#dialogOverlay .al-ask-row.many .al-ask-chev').click()"); time.sleep(0.3)
        check(t, "align notice: the arrow closes it again", t.js("() => { const r = document.querySelector('#dialogOverlay .al-ask-row.many'); return !r.classList.contains('open') && r.querySelector('.al-ask-names').textContent.includes('more'); }"))
        t.dialog_click("Cancel"); time.sleep(0.4)
        # (W2, 2026-12-29) janela Start … from…: origem salva com outras câmeras leva as etiquetas; "From scratch" não
        t.page.click("#rigProfileBtn"); time.sleep(0.6)
        t.js("() => document.querySelector('.rig-profile-menu .rig-prof-new').click()"); time.sleep(0.5)
        t.page.fill("#promptInput", "Tag probe"); time.sleep(0.2)
        t.js("() => document.getElementById('promptOk').click()"); time.sleep(0.8)
        w2 = t.js("""() => { const c = document.querySelector('#dialogOverlay .rig-new-card'), s = c.querySelector('select'), n = c.querySelector('.rig-new-note');
          const read = () => [n.classList.contains('other'), [...n.querySelectorAll('.rig-tag')].map(x => x.textContent), n.textContent];
          const a = read(); s.value = '@current'; s.dispatchEvent(new Event('change')); const b = read(); s.value = ''; s.dispatchEvent(new Event('change')); return [a, b, read()]; }""")
        check(t, "new profile: a source saved with other cameras shows the tags 'Other cameras' and how many are not connected, under its list; From scratch shows the plain note",
              w2[0] == [False, [], "Starts empty. You set it up later."] and w2[1][0] and w2[1][1] == ["Other cameras", "2 not connected"] and re.match(r"The rig in use, as the cameras are now · \d+ cameras", w2[1][2]) and w2[2] == w2[0], w2)
        t.dialog_click("Cancel"); time.sleep(0.8)
        if not t.js("() => !!document.querySelector('.rig-profile-menu')"):
            t.page.click("#rigProfileBtn"); time.sleep(0.6)
        bar = t.js("() => { const f = document.querySelector('.rig-prof-upd'); return f ? f.textContent : ''; }")
        check(t, "update profile: with other cameras connected, the Rig profile menu ends with the four numbers (in the profile, connected, not connected, new) and 'Update profile…' (N3, E3)",
              re.sub(r"^\d+in the profile\d+connected", "", bar) == "2not connected35newUpdate profile…", bar)
        t.js("() => document.querySelector('.rig-prof-upd .rig-prof-act').click()"); time.sleep(0.4)
        # Uma tela só (protótipos ZW1–ZW3, 2026-12-12): o perfil gravado, o perfil depois, e a lista das mudanças, cada
        # uma com a chave de aceitar ou recusar e a sua faixa do rig
        t.wait(lambda: t.js("() => !!document.querySelector('#rigUpdBody .zw-change')") and not t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')"), 15); time.sleep(0.4)
        # A janela começa pela etapa 1, sem disparar nada: a faixa do rig, "Take the photos" e pular (dono, 2026-12-16)
        s1 = t.js("() => { const o = document.getElementById('orderOverlay'), k = {}; o.querySelectorAll('#orderTop .zw-lane i').forEach(c => { k[c.dataset.kind] = (k[c.dataset.kind] || 0) + 1; }); return { title: o.querySelector('h3').textContent, steps: [...o.querySelectorAll('#orderSteps .cs-step')].map(b => [b.dataset.full, b.classList.contains('on')]), kinds: k, legend: o.querySelector('.zw-pos-l').textContent, take: [document.getElementById('orderRetake').textContent, document.getElementById('orderRetake').classList.contains('btn-primary')], next: document.getElementById('orderSave').disabled, skip: [document.getElementById('orderCancel').classList.contains('hidden'), document.getElementById('orderSave').textContent, document.getElementById('orderReset').textContent, document.getElementById('orderReset').disabled], frames: o.querySelectorAll('#orderGallery .carousel .frame').length, upd: document.getElementById('rigUpdOverlay').classList.contains('hidden') }; }")
        check(t, "update profile: it opens on step 1 (Camera positions) without firing anything: one line with every camera (in the profile, new, not connected), 'Take the photos', and Next goes on without photos (no Skip button)",
              s1["title"] == "Update the rig profile “Test Rig”" and s1["steps"] == [["1 Camera positions", True], ["2 Changes", False], ["3 Alignment", False]] and s1["kinds"] == {"in": 25, "new": 35, "gone": 2}
              and "62 cameras" in s1["legend"] and s1["take"] == ["Take the photos", True] and not s1["next"] and s1["skip"] == [True, "Changes →", "Reset cameras order", True] and s1["frames"] == 0 and s1["upd"], s1)
        geo1 = t.js("() => { const o = document.getElementById('orderOverlay'), h = o.querySelector('.sheet-head'), f = o.querySelector('.sheet-actions'), b = document.getElementById('orderSave').getBoundingClientRect(), p = document.getElementById('orderHelp'); return [Math.round(h.getBoundingClientRect().bottom), Math.round(f.getBoundingClientRect().top), Math.round(b.top), Math.round(b.height), Math.round(b.right), getComputedStyle(h).borderBottomWidth, Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))]; }")
        dlg = lambda: t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden') ? null : [document.getElementById('dialogTitle').textContent, [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)]")
        dclick = lambda label: (t.js("(l) => [...document.querySelectorAll('#dialogActions button')].find(b => b.textContent === l).click()", label), time.sleep(0.6))
        t.js("() => document.getElementById('orderSave').click()"); time.sleep(0.6)
        ask1 = dlg(); dclick("Cancel"); stay = t.js("() => !document.getElementById('orderOverlay').classList.contains('hidden')")
        t.js("() => document.getElementById('orderSave').click()"); time.sleep(0.6); dclick("Go on without photos")
        check(t, "... going on from step 1 without the photos asks first (Cancel stays; 'Take the photos' and 'Go on without photos' are there)",
              ask1 == ["Go on without the photos?", ["Cancel", "Go on without photos", "Take the photos"]] and stay, (ask1, stay))
        # (a comparação é com a etapa 2: na 3, o texto do alinhamento ocupa duas linhas e o alto da janela cresce)
        gostep(2)
        geo3 = t.js("() => { const o = document.getElementById('rigUpdOverlay'), h = o.querySelector('.cs-match-head'), f = document.getElementById('rigUpdFoot'), b = [...f.querySelectorAll('button')].pop().getBoundingClientRect(); return [Math.round(h.getBoundingClientRect().bottom), Math.round(f.getBoundingClientRect().top), Math.round(b.top), Math.round(b.height), Math.round(b.right), getComputedStyle(h).borderBottomWidth]; }")
        check(t, "... step 1 has the same frame as the other steps: the line under the text on top at the same height, the same footer (top, button height and right edge), and its text fits one line",
              all(abs(a - b) <= 1 for a, b in zip(geo1[:5], geo3[:5])) and geo1[5] == geo3[5] == "1px" and geo1[6] == 1, (geo1, geo3))
        gostep(3)
        via3 = [t.js("() => +document.getElementById('rigUpdBody').dataset.step"), t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-cap b')].map(b => b.textContent)")]
        # (na etapa 3 quem volta para 2 Changes é o Cancel da janela de escolha)
        t.js("() => [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].find(b => b.textContent === 'Cancel').click()"); time.sleep(0.4)
        press("← Camera positions"); time.sleep(0.6)
        back1k = t.js("() => { const k = {}; document.querySelectorAll('#orderTop .zw-lane i').forEach(c => { k[c.dataset.kind] = (k[c.dataset.kind] || 0) + 1; }); return [k, !document.getElementById('orderOverlay').classList.contains('hidden')]; }")
        check(t, "... from step 1 without photos, a click on a step of the header goes there without touching the order, and Cancel (in the choice window) / '← Camera positions' come back: the line still has every camera",
              via3 == [2, ["27 cameras", "60 cameras"]] and back1k == [{"in": 25, "new": 35, "gone": 2}, True], (via3, back1k))
        t.js("() => document.getElementById('orderSave').click()"); time.sleep(0.6); dclick("Go on without photos")
        chg = lambda: t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-change')].map(c => [c.dataset.c, c.querySelector('.n').textContent, ((s) => s.textContent !== 'Accept' ? s.textContent : s.classList.contains('on') ? 'Accepted' : 'Not accepted')(c.querySelector('.st'))])")
        st = lambda c: next((x[2] for x in chg() if x[0] == c), None)
        swc = lambda c: (t.js("(c) => document.querySelector('#rigUpdBody .zw-change[data-c=' + c + '] .zw-l .zw-sw').click()", c), time.sleep(0.3))
        openc = lambda c: (t.js("(c) => document.querySelector('#rigUpdBody .zw-change[data-c=' + c + '] .zw-l .tx').click()", c), time.sleep(0.3))
        caps = lambda: t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-cap b')].map(b => b.textContent)")
        c0 = chg()
        cells = t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-lane')].map(l => l.querySelectorAll('i').length)")
        check(t, "... it opens on one screen: the saved profile, the profile after the update and the changes, each with its state and its line of the rig; Cancel / Replace / Save as new profile…",
              step() == 0 and [b[0] for b in foot()] == ["Cancel", "← Camera positions", "Alignment →"] and hdr() == [["1 Camera positions", False], ["2 Changes", True], ["3 Alignment", False]] and hdr_text() == ["1", "2 Changes", "3"] and not t.js("() => !!document.querySelector('.rig-profile-menu')")
              and c0 == [["add", "35", "Accepted"], ["copy", "35", "Accepted"], ["gone", "2", "Accepted"], ["same", "25", "Nothing to do"]]
              and caps() == ["27 cameras", "60 cameras"] and len(cells) == 6 and set(cells) == {62}, (c0, caps(), cells, foot()))
        # (por padrão todas as mudanças vêm ligadas; dono, 2026-12-15. O resto do roteiro parte de copy e gone desligadas.)
        swc("copy"); swc("gone")
        check(t, "... every change comes accepted by default; turning two of them off leaves them 'Not accepted' and the two cameras not connected stay (62 cameras)",
              st("copy") == "Not accepted" and st("gone") == "Not accepted" and caps()[1] == "62 cameras", (chg(), caps()))
        h0 = t.js("() => document.querySelector('.pu-sheet').getBoundingClientRect().height")
        swc("gone")
        g1 = [st("gone"), caps()[1]]
        t.undo(); time.sleep(0.3)
        check(t, "... the switch of a change accepts it for all its cameras (the two not connected leave: 60 cameras after the update), and ⌘Z undoes it",
              g1 == ["Accepted", "60 cameras"] and st("gone") == "Not accepted" and caps()[1] == "62 cameras", (g1, st("gone"), caps()))
        openc("add")
        ln = t.js("() => { const b = document.querySelector('#rigUpdBody .zw-change[data-c=add] .zw-lane').getBoundingClientRect(); return [b.left, b.top + 8, b.width]; }")
        t.page.mouse.move(ln[0] + ln[2] * 0.70, ln[1]); t.page.mouse.down(); t.page.mouse.move(ln[0] + ln[2] * 0.85, ln[1], steps=5); t.page.mouse.up(); time.sleep(0.4)
        selbar = t.js("() => { const b = document.querySelector('#rigUpdBody .zw-selbar .nm'); return b ? b.textContent : ''; }")
        marks = t.js("() => [document.querySelectorAll('#rigUpdBody .zw-row.top .zw-selbox').length, document.querySelectorAll('#rigUpdBody .zw-change[data-c=add] .zw-selbox').length]")
        t1 = t.js("() => { const b = document.querySelector('#rigUpdBody .zw-selbar'); return [b.querySelector('.ct').textContent, b.querySelector('.zw-sw').getAttribute('aria-checked'), b.querySelector('.zw-x').textContent, b.querySelectorAll('.zw-pick').length]; }")
        dimmed = t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-row.top .zw-lane.ref')].map(l => { const o = [...l.querySelectorAll('i.out')].map(c => +c.dataset.k), n = l.querySelectorAll('i').length; return [o.length, n, Math.min(...o), Math.max(...o), getComputedStyle(l.querySelector('i.out')).opacity, (() => { const k = l.querySelector('i:not(.out):not(.off)'); return k ? getComputedStyle(k).opacity : '1'; })()]; })")
        check(t, "... with a stretch chosen, Saved profile and After the update dim every camera outside it (the ones inside stay as they are)",
              len(dimmed) == 2 and all(d[0] < d[1] and d[0] > d[1] - 20 and float(d[4]) < 0.3 and float(d[5]) > 0.5 for d in dimmed), dimmed)
        tops = t.js("() => { const d = document.querySelector('#rigUpdBody .zw-change.open .zw-det'); return [d.querySelector('.zw-side').getBoundingClientRect().top, d.querySelector('.zw-selbar').getBoundingClientRect().top]; }")
        check(t, "... the Show column starts at the same height as the bar of what is chosen", abs(tops[0] - tops[1]) < 1.5, tops)
        filt = t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-change.open .zw-side .zw-filter')].map(b => [b.firstChild.textContent, b.querySelector('.n').textContent, b.classList.contains('on')])")
        check(t, "... the filters are a column on the left of the list, each with its amount on the right (All first; the stretch is the one on)",
              len(filt) >= 2 and filt[0][0] == "All" and filt[0][1] == "35" and [f[2] for f in filt].count(True) == 1 and filt[1][2] and filt[1][0].startswith("The stretch"), filt)
        t.js("() => document.querySelector('#rigUpdBody .zw-selbar .zw-sw').click()"); time.sleep(0.4)
        t1b = t.js("() => { const b = document.querySelector('#rigUpdBody .zw-selbar'); return [b.querySelector('.ct').textContent, b.querySelector('.zw-sw').getAttribute('aria-checked')]; }")
        check(t, "... the bar of what is chosen has the count and one switch, like the changes (no pair of buttons): 'All accepted' and on; one click and none of them is accepted",
              t1[0] == "All accepted" and t1[1] == "true" and t1[2] == "Clear selection" and t1[3] == 0 and t1b[1] == "false" and t1b[0].startswith("0 accepted"), (t1, t1b))
        mixed = st("add"); shown = t.js("() => document.querySelectorAll('#rigUpdBody .zw-cam').length")
        import re as _re
        mm = _re.match(r"(\d+) accepted · (\d+) not", mixed or "")
        check(t, "... opening a change shows its cameras; dragging on its line selects a stretch, and Do not accept takes only that stretch out (the state says how many of each)",
              "cameras" in selbar and marks == [2, 1] and bool(mm) and int(mm.group(1)) + int(mm.group(2)) == 35 and shown == int(mm.group(2)) and caps()[1] == "%d cameras" % (62 - int(mm.group(2)))
              and t.js("() => document.querySelector('.pu-sheet').getBoundingClientRect().height") == h0, (selbar, mixed, shown, caps()))
        t.js("() => document.querySelector('#rigUpdBody .zw-cam .zw-sw').click()"); time.sleep(0.3)
        one = st("add")
        check(t, "... the switch of one camera changes only that camera", bool(mm) and one == "%d accepted · %d not" % (int(mm.group(1)) + 1, int(mm.group(2)) - 1), (mixed, one))
        # A caixa de uma câmera (dono, 2026-12-15): marca a câmera nas duas faixas de cima e na faixa do mouse, aparece
        # devagar, e fica do lado de onde o mouse veio
        cellxy = lambda sel, n: t.js("(a) => { const c = document.querySelector(a[0] + ' i:nth-child(' + a[1] + ')').getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; }", [sel, n])
        tipst = lambda: t.js("() => { const b = document.querySelector('.zw-tip'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent, op: +getComputedStyle(b).opacity, left: r.left, right: r.right, inside: r.bottom <= innerHeight && r.right <= innerWidth && r.left >= 0, hot: document.querySelectorAll('#rigUpdBody .zw-lane i.hot').length }; }")
        lane_gone = "#rigUpdBody .zw-change[data-c=add] .zw-lane"
        p38, p40 = cellxy(lane_gone, 46), cellxy(lane_gone, 48)
        t.page.mouse.move(p38[0], p38[1]); time.sleep(0.2); t.page.mouse.move(p40[0], p40[1]); time.sleep(0.05)
        early = tipst(); time.sleep(0.9); tr = tipst()
        p42 = cellxy(lane_gone, 50)
        t.page.mouse.move(p42[0], p42[1]); time.sleep(0.2); t.page.mouse.move(p40[0], p40[1]); time.sleep(0.9); tl = tipst()
        check(t, "... pointing at a camera marks it on the line under the mouse (and on the top lines that have it), and its box says what changes on it, inside the window",
              bool(tr) and 1 <= tr["hot"] <= 3 and "new" in tr["text"] and tr["inside"] and tr["op"] > 0.95, tr)
        pout = cellxy(lane_gone, 36)
        t.page.mouse.move(pout[0], pout[1]); time.sleep(0.8); tout = tipst()
        check(t, "... with cameras chosen, the box only comes up for them (a camera of the change outside the stretch shows none)", bool(tout) and tout["op"] == 0, tout)
        refw = lambda k: t.js("(k) => document.querySelector('#rigUpdBody .zw-row.top .zw-lane.ref i[data-k=\"' + k + '\"]').getBoundingClientRect().width", k)
        b10, b48 = refw(10), refw(48)
        q10 = cellxy("#rigUpdBody .zw-row.top .zw-lane.ref", 10)
        t.page.mouse.move(q10[0] - 6, q10[1]); time.sleep(0.1); t.page.mouse.move(q10[0], q10[1]); time.sleep(0.6); o10 = refw(10)
        q48 = cellxy("#rigUpdBody .zw-row.top .zw-lane.ref", 48)
        t.page.mouse.move(q48[0] - 3, q48[1]); time.sleep(0.1); t.page.mouse.move(q48[0], q48[1]); time.sleep(0.7); o48 = refw(48)
        t.page.mouse.move(5, 5); time.sleep(0.4)
        check(t, "... with cameras chosen, the lens of Saved profile only opens over them (outside the stretch the line stays as it is)", abs(o10 - b10) < 0.3 and o48 > b48 * 1.1, (b10, o10, b48, o48))
        check(t, "... the box comes in slowly (not there at once) and stays on the side the mouse came from: going right it is on the left, going left on the right",
              bool(early) and early["op"] < 0.5 and tr["right"] <= p40[0] and bool(tl) and tl["left"] >= p40[0], (early, tr and [tr["left"], tr["right"]], tl and [tl["left"], tl["right"]], p40))
        # casa vazia: sem caixa e sem marca; a lupa nas duas faixas de cima; setas; clique tira o trecho (dono, 2026-12-15)
        p5 = cellxy(lane_gone, 5)
        t.page.mouse.move(p5[0], p5[1]); time.sleep(0.8); toff = tipst()
        check(t, "... on a place of the line that has no camera of that change, no box and no mark", bool(toff) and toff["op"] == 0 and toff["hot"] == 0, toff)
        top2 = "#rigUpdBody .zw-row.top .zw-lane.ref"
        wid = lambda n: t.js("(a) => [...document.querySelectorAll(a[0])].map(l => l.querySelector('i:nth-child(' + a[1] + ')').getBoundingClientRect().width)", [top2, n])
        t.js("() => { const x = document.querySelector('#rigUpdBody .zw-selbar .zw-x'); if (x) x.click(); }"); time.sleep(0.4)  # (com câmeras escolhidas a lupa só abre nelas)
        w0 = wid(31)
        p31 = cellxy(top2, 31)
        t.page.mouse.move(p31[0] - 20, p31[1]); time.sleep(0.1); t.page.mouse.move(p31[0], p31[1]); time.sleep(0.9)
        w1 = wid(31); far = wid(3)
        t.page.mouse.move(5, 5); time.sleep(0.6)
        w2 = wid(31)
        check(t, "... on Saved profile the mouse opens the lens of the Guided aim map on that line only (After the update stays), the far places stay, and it closes when the mouse leaves",
              len(w0) == 2 and w1[0] > w0[0] * 1.3 and abs(w1[1] - w0[1]) < 0.6 and all(abs(a - b) < 0.6 for a, b in zip(w0, far)) and all(abs(a - b) < 0.3 for a, b in zip(w0, w2)), (w0, w1, far, w2))
        arrows = t.js("() => [...document.querySelectorAll('#rigUpdBody .zw-change')].map(c => { const v = c.querySelector('.cv'), p = c.querySelector('.cv svg path'); return [c.dataset.c, p ? p.getAttribute('d') : '', c.classList.contains('open'), getComputedStyle(v).borderTopWidth, p ? p.getAttribute('fill') : '']; })")
        check(t, "... every change that opens has a filled triangle with no box (down on the open one, 'add'; to the right on the closed ones); 'cameras unchanged' has none",
              arrows[0][1] == "M1 3h10L6 10z" and all(a[1] == "M3 1v10l7-5z" for a in arrows[1:3]) and arrows[3][1] == "" and all(a[3] == "0px" for a in arrows) and arrows[0][4] == "currentColor" and [a[0] for a in arrows if a[2]] == ["add"], arrows)
        geo = t.js("() => { const a = document.querySelector('#rigUpdBody .zw-row.top .zw-lane.ref'), b = document.querySelector('#rigUpdBody .zw-change[data-c=add] .zw-lane'); const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(), last = b.children[b.querySelectorAll('i').length - 1].getBoundingClientRect(), ca = a.children[30].getBoundingClientRect(), cb = b.children[30].getBoundingClientRect(); return [Math.abs(ra.width - rb.width), last.right <= rb.right + 0.5, Math.abs((ca.left - ra.left) - (cb.left - rb.left))]; }")
        check(t, "... the lines of the changes are as wide as the two at the top, and every place sits inside its own line (the last one does not stick out)", geo[0] < 3 and geo[1] and geo[2] < 1.5, geo)
        psh = cellxy("#rigUpdBody .zw-row.top .zw-lane.ref", 12)
        t.page.mouse.move(psh[0] - 8, psh[1]); time.sleep(0.1); t.page.mouse.move(psh[0], psh[1]); time.sleep(0.7)
        hotst = t.js("() => { const h = document.querySelector('#rigUpdBody .zw-row.top .zw-lane.ref i.hot'); if (!h) return null; const cs = getComputedStyle(h), b = h.getBoundingClientRect(), l = h.parentElement.getBoundingClientRect(); return [cs.position, cs.outlineColor, b.left >= l.left - 1 && b.right <= l.right + 1 && b.width > 2, Math.abs((b.left + b.right) / 2 - %f) < b.width]; }" % psh[0])
        t.page.mouse.move(5, 5); time.sleep(0.3)
        check(t, "... the camera under the mouse keeps its place in the line under the lens (not pulled out of it) and its outline is the green of the theme, not white",
              bool(hotst) and hotst[0] == "absolute" and hotst[1] != "rgb(255, 255, 255)" and hotst[2] and hotst[3], hotst)
        cnt = lambda: t.js("() => [(document.querySelector('#rigUpdBody .zw-selbar .nm') || {}).textContent || '', document.querySelectorAll('#rigUpdBody .zw-cam').length]")
        pc = cellxy("#rigUpdBody .zw-change[data-c=add] .zw-lane", 40)
        t.page.mouse.click(pc[0], pc[1]); time.sleep(0.5); single = cnt()
        pe = cellxy("#rigUpdBody .zw-change[data-c=add] .zw-lane", 5)
        t.page.mouse.click(pe[0], pe[1]); time.sleep(0.5); none = cnt()
        psv = cellxy("#rigUpdBody .zw-row.top .zw-lane.ref", 10)
        t.page.mouse.move(psv[0] - 10, psv[1]); time.sleep(0.1); t.page.mouse.move(psv[0], psv[1]); time.sleep(0.9); tsv = tipst()
        t.page.mouse.move(5, 5); time.sleep(0.3)
        check(t, "... on Saved profile the box says what the profile has saved for the camera (not what changes)", bool(tsv) and "saved profile" in tsv["text"] and "Alignment saved" in tsv["text"], tsv)
        wl = lambda: t.js("() => document.querySelector('#rigUpdBody .zw-change[data-c=add] .zw-lane i[data-k=\"40\"]').getBoundingClientRect().width")
        wl0 = wl(); t.page.mouse.move(pc[0] - 6, pc[1]); time.sleep(0.1); t.page.mouse.move(pc[0], pc[1]); time.sleep(0.6); wl1 = wl(); t.page.mouse.move(5, 5); time.sleep(0.3)
        check(t, "... the lens is only on Saved profile and After the update: the line of a change does not widen under the mouse", abs(wl0 - wl1) < 0.3, (wl0, wl1))
        check(t, "... a click on a camera of the line chooses only that camera; a click where the change has no camera takes the choice away (the list is all its cameras again)",
              single[1] == 1 and " · " in single[0] and "cameras" not in single[0] and none == ["", 35] and st("add") == one, (single, none, st("add"), one))
        t.page.mouse.move(5, 5)
        ls = "#rigUpdBody .zw-change[data-c=same] .zw-lane"
        s3, s9 = cellxy(ls, 4), cellxy(ls, 10)
        t.page.mouse.move(s3[0], s3[1]); t.page.mouse.down(); t.page.mouse.move(s9[0], s9[1], steps=4); t.page.mouse.up(); time.sleep(0.5)
        same = t.js("() => [document.querySelectorAll('#rigUpdBody .zw-change[data-c=same] .zw-selbox').length, document.querySelectorAll('#rigUpdBody .zw-row.top .zw-selbox').length, document.querySelectorAll('#rigUpdBody .zw-det').length, document.querySelectorAll('#rigUpdBody .zw-change.open').length, document.querySelectorAll('#rigUpdBody .zw-row.top .zw-lane.ref i.out').length > 0]")
        t.page.mouse.move(5, 5)
        capxy = t.js("() => { const r = document.querySelector('#rigUpdBody .zw-cap').getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; }")
        time.sleep(0.4); t.page.mouse.click(capxy[0], capxy[1]); time.sleep(0.4)
        outclr = t.js("() => document.querySelectorAll('#rigUpdBody .zw-selbox').length")
        s3, s9 = cellxy(ls, 4), cellxy(ls, 10)  # (a lista subiu: a mudança que estava aberta fechou)
        t.page.mouse.move(s3[0], s3[1]); t.page.mouse.down(); t.page.mouse.move(s9[0], s9[1], steps=4); t.page.mouse.up(); time.sleep(0.5)
        re3 = t.js("() => document.querySelectorAll('#rigUpdBody .zw-selbox').length")
        check(t, "... with a stretch chosen, a click anywhere outside the lines lets it go", outclr == 0 and re3 == 3, (outclr, re3))
        t.page.mouse.move(5, 5)
        openc("add"); same2 = t.js("() => document.querySelectorAll('#rigUpdBody .zw-change[data-c=same] .zw-selbox').length"); openc("add")
        check(t, "... 'cameras unchanged' takes a stretch too: marked on its line and on the two at the top, with no list under it; opening another change lets it go",
              same == [1, 2, 0, 0, True] and same2 == 0, (same, same2))
        gostep(3)
        alv = lambda: t.js("""() => { const m = document.getElementById('csAlignMain'), b = document.querySelector('#rigUpdSteps .cs-step[data-s="3"]');
            return { inUpd: m.parentElement.classList.contains('pu-sheet'), shown: m.offsetParent !== null, body: getComputedStyle(document.getElementById('rigUpdBody')).display,
              objs: m.querySelectorAll('.al-obj').length, items: m.querySelectorAll('.ma-item').length, sub: b ? b.dataset.sub || '' : '', prog: b ? [...b.querySelectorAll('.cs-sub-prog i')].map((i) => i.classList.contains('on') ? 1 : 0).join('') : '',
              cs: document.getElementById('camSettingsOverlay').classList.contains('hidden'), text: document.getElementById('rigUpdSub').textContent,
              dlg: !document.getElementById('alModeOverlay').classList.contains('hidden'), dfoot: [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].map((x) => x.textContent),
              over: (() => { const a = document.getElementById('alModeOverlay'), u = document.getElementById('rigUpdOverlay'); return +getComputedStyle(a).zIndex > +getComputedStyle(u).zIndex; })() }; }""")
        a3 = [step(), hdr(), [b[0] for b in foot()], alv()]
        check(t, "... 3 Alignment starts with the window that chooses Automatic or Manual, on top of Update profile, with Cancel, Skip alignment, Use the photos of step 1 and Fire; the step button says just '3 Alignment'; Camera settings stays closed",
              a3[0] == 2 and a3[1][:2] == [["1 Camera positions", False], ["2 Changes", False]] and a3[1][2] == ["3 Alignment", True] and hdr_text() == ["1", "2", "3 Alignment"] and a3[2] == []
              and a3[3]["dlg"] and a3[3]["over"] and a3[3]["dfoot"] == ["Cancel", "Skip alignment", "Use the photos of step 1", "Fire"] and a3[3]["inUpd"] and a3[3]["body"] == "none" and a3[3]["cs"], a3)
        t.js("() => [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].find(b => b.textContent === 'Skip alignment').click()"); time.sleep(0.4)
        skip = [t.dialog_title(), t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)")]
        t.dialog_click("Cancel"); time.sleep(0.3)
        check(t, "... Skip alignment asks first, with Replace and Save as new profile… right there", skip == ["Skip the alignment?", ["Cancel", "Replace “Test Rig”", "Save as new profile…"]] and step() == 2, skip)
        t.js("() => document.querySelector('#rigUpdSteps .cs-step[data-s=\"1\"]').click()"); time.sleep(0.5)
        check(t, "... the steps at the top are only a sign: clicking 1 from 3 Alignment goes nowhere (the way is the buttons at the foot)", step() == 2 and t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')"), step())
        gostep(2)
        back2 = alv()
        check(t, "... back on 2 Changes the alignment screen and the choice window are out of the way and the changes are back", not back2["shown"] and back2["body"] != "none" and not back2["dlg"], back2)
        gostep(3); t.js("() => [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].find(b => b.textContent === 'Cancel').click()"); time.sleep(0.5)
        check(t, "... Cancel in the choice window goes back to 2 Changes", step() == 0 and not alv()["dlg"], (step(), alv()["dlg"]))
        # volta à sugestão das novas e tira as duas não conectadas, para conferir o que é gravado
        if st("add") != "Accepted": swc("add")
        if st("add") != "Accepted": swc("add")
        swc("gone")
        ready = [st("add"), st("gone"), caps()[1]]
        press("Save as new profile…"); time.sleep(0.4)
        s2 = summary()
        marks = t.js("() => [...document.querySelectorAll('.pu-rigpic svg rect')].map(r => r.getAttribute('fill'))")
        check(t, "... Save as new profile… goes to the name, with the summary of what is saved and the rig drawn",
              ready == ["Accepted", "Accepted", "60 cameras"] and step() == 3 and "Leave the profile=2" in s2 and "Cameras in the profile=60" in s2 and "Without alignment=35" in s2 and "New cameras added=35" in s2
              and len(marks) == 62 and marks.count("var(--noct-pending)") == 35, (ready, step(), s2, len(marks)))
        name_in = t.js("() => document.getElementById('rigUpdName').value")
        t.page.fill("#rigUpdName", "Test Rig"); time.sleep(0.2)
        err = t.js("() => [document.querySelector('.pu-err').textContent, [...document.querySelectorAll('#rigUpdFoot button')].find(b => b.textContent === 'Save as new profile').disabled]")
        check(t, "... the new profile is the suggestion ('Test Rig 2'); the name of the profile being updated points to Replace",
              name_in == "Test Rig 2" and err == ["That is the profile you are updating. To replace it, use Replace \u201cTest Rig\u201d.", True], (name_in, err))
        check(t, "... the window keeps its full height on both screens",
              abs(t.js("() => document.querySelector('.pu-sheet').getBoundingClientRect().height") - t.js("() => innerHeight * 0.86")) < 2)
        t.page.fill("#rigUpdName", "Test Rig 2"); time.sleep(0.2)
        press("Save as new profile")
        t.wait(lambda: t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), 10)
        time.sleep(3)
        d = api("list")
        cams = next(p for p in d["profiles"] if p["name"] == "Test Rig 2")["cameras"] if any(p["name"] == "Test Rig 2" for p in d["profiles"]) else 0
        check(t, "... Save as new profile makes 'Test Rig 2' with the cameras connected and puts it in use; 'Test Rig' stays",
              d["current"] == "Test Rig 2" and cams == 60 and any(p["name"] == "Test Rig" and p["cameras"] == 27 for p in d["profiles"]), (d["current"], cams, [(p["name"], p["cameras"]) for p in d["profiles"]]))
        t.page.click("#rigProfileBtn"); time.sleep(0.5)
        no_bar = not t.js("() => !!document.querySelector('.rig-prof-upd')")
        t.page.keyboard.press("Escape"); time.sleep(0.3)
        check(t, "... afterwards the cameras are the profile's: no −N +M and no update offer", no_bar and t.js("() => document.getElementById('rigProfileEquip').classList.contains('hidden')"))
        t.undo(); time.sleep(3)
        d = api("list")
        shown = not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')")
        check(t, "... ⌘Z brings back 'Test Rig' in use, takes 'Test Rig 2' away and opens the window again at the name",
              d["current"] == "Test Rig" and not any(p["name"] == "Test Rig 2" for p in d["profiles"]) and shown and step() == 3, (d["current"], [p["name"] for p in d["profiles"]], shown, step()))
        t.undo(); time.sleep(0.4)
        check(t, "... the next ⌘Z goes back to the step it came from (the alignment)", step() == 2, step())
        for _ in range(18): t.undo(); time.sleep(0.25)
        back0 = [step(), st("gone"), st("add"), not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden')")]
        check(t, "... ⌘Z goes back, decision by decision, to the start of the update and no further (nothing from before the update comes back)",
              back0 == [0, "Accepted", "Accepted", True, True], back0)
        t.redo(); time.sleep(0.4)
        check(t, "... ⌘⇧Z goes forward again (the first decision)", st("add") != "Accepted" or st("gone") != "Not accepted", chg())
        at = step()
        t.page.keyboard.press("Escape"); time.sleep(0.3)
        ask = [t.dialog_title(), t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)")]
        check(t, "... leaving the update asks first (Keep updating / Leave)", ask == ["Leave the update?", ["Keep updating", "Leave"]], ask)
        t.dialog_click("Leave"); time.sleep(0.3)
        closed = t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')")
        t.undo(); time.sleep(0.4)
        check(t, "... Cancel (or Esc) in the middle, then ⌘Z: the window opens again where it was", closed and step() == at and not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), (closed, step(), at))
        t.page.keyboard.press("Escape"); time.sleep(0.3); t.dialog_click("Leave"); time.sleep(0.3)
        # Find by photo: o Reorder cameras, e depois o passo 2; Overwrite grava por cima do perfil em uso
        t.dismiss()
        t.page.click("#rigProfileBtn"); time.sleep(0.5)
        t.js("() => document.querySelector('.rig-prof-upd .rig-prof-act').click()"); time.sleep(0.3)
        t.wait(lambda: not t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')") and t.js("() => document.getElementById('orderRetake').textContent") == "Take the photos", 15)
        t.js("() => document.getElementById('orderRetake').click()")
        t.wait(lambda: not t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')") and not t.js("() => document.getElementById('orderSave').disabled"), 60); time.sleep(0.5)
        lane1 = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'), b = l.querySelector('.zw-bracket').getBoundingClientRect(), c = l.children[0].getBoundingClientRect(); return [l.querySelectorAll('i').length, l.querySelectorAll('.zw-bracket').length + (b.top >= l.getBoundingClientRect().bottom ? 0 : 9) + l.querySelectorAll('.zw-selbox').length, Math.abs(b.left - c.left) < 4, document.getElementById('orderRetake').textContent]; }")
        check(t, "... with the photos, the photo chosen in the row is marked on the line (a bracket under its place, no box), and the button turns into 'Take new photos'", lane1 == [62, 1, True, "Take new photos"], lane1)
        t.js("() => document.querySelectorAll('#orderGallery .carousel .frame')[7].click()"); time.sleep(0.4)
        lane2 = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'), b = l.querySelector('.zw-bracket').getBoundingClientRect(), c = l.children[7].getBoundingClientRect(); return Math.abs(b.left - c.left) < 4; }")
        vw = lambda: t.js("() => { const v = document.querySelector('#orderTop .zw-view'), l = v.parentElement.getBoundingClientRect(), r = v.getBoundingClientRect(), b = document.querySelector('#orderTop .zw-bracket').getBoundingClientRect(); return [+v.dataset.a, +v.dataset.b, Math.round((r.left - l.left) / l.width * 62), b.top - r.bottom]; }")
        v0 = vw()
        t.js("() => { const c = document.querySelector('#orderGallery .carousel'); c.scrollLeft = c.scrollWidth; }"); time.sleep(1.5); v1 = vw()
        l20 = t.js("() => { const c = document.querySelector('#orderTop .zw-lane').children[20].getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; }")
        t.page.mouse.click(l20[0], l20[1]); time.sleep(1.5); v2 = vw(); t.page.mouse.move(5, 5); time.sleep(0.4)
        selstill = t.js("() => [...document.querySelectorAll('#orderGallery .carousel > *')].findIndex(f => f.classList.contains('selected'))")
        check(t, "... a box on the line shows which cameras the row of thumbnails is showing (with room between it and the bracket of the chosen ones); it follows the scroll, and a click on the line takes the row there without changing the photo chosen",
              v0[0] == 0 and v0[2] == 0 and v0[3] >= 4 and v1[1] == 59 and v1[0] > v0[0] and v2[0] < 20 <= v2[1] + 2 and v2[0] < v1[0] and selstill == 7, (v0, v1, v2, selstill))
        t.js("() => { document.querySelector('#orderGallery .carousel').scrollLeft = 0; }"); time.sleep(0.3)
        tools = t.js("() => [...document.querySelectorAll('#orderGallery .stage-tools button')].map(b => [b.textContent, b.disabled])")
        side = t.js("() => { const a = document.querySelector('#orderGallery .stage-tools').getBoundingClientRect(), s = document.querySelector('#orderGallery .stage').getBoundingClientRect(), c = document.querySelector('#orderGallery .order-ctrls').getBoundingClientRect(); return [a.left - s.left < 20, c.width === 0 || a.right < c.left, (() => { const q = document.querySelector('#orderGallery .order-ctrls'), n = q.children[2].getBoundingClientRect(), l = q.querySelector('.cs-review-speedlabel').getBoundingClientRect(); return Math.abs(l.left - n.right) < 1.5; })() && Math.round(c.height) === 30 && Math.round(document.getElementById('orderReshoot').getBoundingClientRect().height) === 28]; }")
        spd = lambda: t.js("() => document.querySelector('#orderGallery .order-ctrls .cs-review-speed').textContent")
        sp0 = spd(); t.js("() => document.querySelector('#orderGallery .order-ctrls button[title=Faster]').click()"); time.sleep(0.2); sp1 = spd()
        check(t, "... Identify and Reshoot sit at the top left of the large photo (clear of the play bar), and the play panel is as tall as those buttons (30 px with its frame)", side == [True, True, True] and sp0 == "1.0x" and sp1 != "1.0x", (side, sp0, sp1))
        f7 = lambda: t.js("() => [...document.querySelectorAll('#orderGallery .carousel .frame')].slice(6, 9).map(f => f.title)")
        cap7 = lambda: t.js("() => document.querySelector('#orderGallery .stage-caption .caption-file').textContent")
        before7, capb = f7(), cap7()
        during = t.js("() => { document.getElementById('orderReshoot').click(); return [document.getElementById('orderReshoot').textContent, document.getElementById('orderSave').disabled, document.getElementById('orderRetake').disabled]; }")
        t.wait(lambda: t.js("() => document.getElementById('orderReshoot').textContent") == "Reshoot", 40); time.sleep(0.8)
        after = [cap7(), t.js("() => document.querySelectorAll('#orderGallery .carousel .frame').length"), t.js("() => [...document.querySelectorAll('#orderGallery .carousel > *')].findIndex(f => f.classList.contains('selected'))"), t.js("() => document.getElementById('orderSave').disabled")]
        check(t, "... over the large photo: Identify and Reshoot; Reshoot takes a new photo with that camera only (the photo changes, the others, the order and the choice stay), and the window waits meanwhile",
              tools == [["Identify", False], ["Reshoot", False]] and during == ["Shooting…", True, True] and after[0] != capb and after[1:] == [60, 7, False] and f7()[0] == before7[0] and f7()[2] == before7[2], (tools, during, capb, after))
        nozoom = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'), g = [...l.querySelectorAll('i.g:not(.pick)')][0]; return [+getComputedStyle(l.querySelector('i.pick')).opacity, +getComputedStyle(g).opacity]; }")
        lc = t.js("() => { const c = document.querySelector('#orderTop .zw-lane').children[30].getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2, c.width]; }")
        t.page.mouse.move(lc[0] - 8, lc[1]); time.sleep(0.1); t.page.mouse.move(lc[0], lc[1]); time.sleep(0.9)
        dim1 = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'), h = l.querySelector('i.hot'); return [+getComputedStyle(l.children[7]).opacity, +getComputedStyle(l.children[50]).opacity, h ? +getComputedStyle(h).opacity : -1]; }")
        tip1 = t.js("() => { const b = document.querySelector('.zw-tip'), l = document.querySelector('#orderTop .zw-lane'), c = l.querySelector('i.hot'); return [b ? b.textContent : '', +getComputedStyle(b).opacity > 0.9 && b.getBoundingClientRect().top >= l.getBoundingClientRect().bottom && l.getBoundingClientRect().left >= document.querySelector('.zw-pos-l').getBoundingClientRect().right, c ? c.getBoundingClientRect().width : 0]; }")
        t.page.mouse.move(5, 5); time.sleep(0.4)
        check(t, "... clicking another photo moves the mark; the mouse on the line opens the lens (the cameras not chosen dim meanwhile) and a box that only talks about the place of the camera",
              lane2 and "Place " in tip1[0] and "in this order" in tip1[0] and tip1[1] and tip1[2] > lc[2] * 1.3 and "ISO" not in tip1[0] and dim1[0] == 1 and dim1[1] < 0.4 and dim1[2] < 0.4 and nozoom == [1, 0.6], (lane2, tip1, lc, dim1, nozoom))
        t.js("() => document.querySelector('#orderGallery .carousel .frame').click()"); time.sleep(0.3)
        hidden = t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')")
        names = lambda: t.js("() => [...document.querySelectorAll('#orderGallery .carousel .frame')].slice(0, 6).map(f => f.title.split(' \u00b7 ')[1])")
        n0 = names()
        time.sleep(0.8)
        t.js("() => document.querySelectorAll('#orderGallery .carousel .frame')[7].click()"); time.sleep(0.9)
        lockw = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'); return [l.children[7].getBoundingClientRect().width, l.children[45].getBoundingClientRect().width]; }")
        t.js("() => document.querySelector('#orderGallery .carousel .frame').click()"); time.sleep(0.8)
        lockw2 = t.js("() => { const l = document.querySelector('#orderTop .zw-lane'); return [l.children[0].getBoundingClientRect().width, l.children[7].getBoundingClientRect().width, l.children[45].getBoundingClientRect().width]; }")
        check(t, "... choosing a photo does not open the lens by itself (only the mouse on the line does)", abs(lockw[0] - lockw[1]) < 0.5 and abs(lockw2[0] - lockw2[2]) < 0.5, (lockw, lockw2))
        t.page.click("#orderMoveTo"); t.page.keyboard.type("a3x-.,"); mv1 = t.js("() => document.getElementById('orderMoveTo').value")
        t.page.keyboard.press("ArrowUp"); mv2 = t.js("() => document.getElementById('orderMoveTo').value")
        t.page.keyboard.press("Escape"); mv3 = t.js("() => [document.getElementById('orderMoveTo').value, document.activeElement.id]")
        check(t, "... Move to takes only digits, the arrows add and take 1, and Esc gives up and leaves the box (like the number boxes of Align photos)", mv1 == "3" and mv2 == "4" and mv3 == ["", ""], (mv1, mv2, mv3))
        t.page.fill("#orderMoveTo", "5"); t.page.press("#orderMoveTo", "Enter"); time.sleep(0.8)
        n1 = names()
        flashed = t.js("() => document.querySelectorAll('#orderGallery .carousel .frame.flash-move').length")
        rs0 = t.js("() => document.getElementById('orderReset').disabled")
        t.js("() => document.getElementById('orderReset').click()"); time.sleep(0.8)
        rs1 = [names(), t.js("() => document.getElementById('orderReset').disabled")]
        t.js("() => document.activeElement && document.activeElement.blur()")
        t.undo(); time.sleep(0.8)
        check(t, "... 'Reset cameras order' lights up once the order changed, puts the photos back in the order the window opened with, and ⌘Z brings the change back",
              rs0 is False and rs1 == [n0, True] and names() == n1, (rs0, rs1, names()))
        check(t, "... Reorder cameras: Move to takes the chosen photo to the position typed (R1), and its border blinks", n1[4] == n0[0] and n1[0] == n0[1] and flashed == 1, (n0, n1, flashed))
        t.js("() => document.activeElement.blur()"); t.undo(); time.sleep(0.8)
        bar = t.js("() => [...document.querySelectorAll('#orderGallery .order-ctrls button')].map(b => b.title)")
        t.js("() => document.querySelectorAll('#orderGallery .order-ctrls button')[1].click()"); time.sleep(0.4)
        playing = t.js("() => document.querySelectorAll('#orderGallery .order-ctrls button')[1].title")
        t.page.click("#orderGallery .carousel .frame:nth-child(2)"); time.sleep(0.3)
        stopped = t.js("() => document.querySelectorAll('#orderGallery .order-ctrls button')[1].title")
        check(t, "... playing, a click on a photo stops the play", playing == "Pause" and stopped == "Play the sequence", (playing, stopped))
        t.js("() => document.activeElement.blur()"); t.undo(); time.sleep(0.5)
        check(t, "... in Reorder cameras, ⌘Z undoes only its own steps (nothing from outside the window)",
              not t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')") and t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden')"))
        check(t, "... Reorder cameras has the play bar over the large photo (‹ ▶ › Speed − +)", bar[:5] == ["Previous photo", "Play the sequence", "Next photo", "Slower", "Faster"] and len(bar) == 7, bar)
        flow = t.js("() => [!document.getElementById('orderSteps').classList.contains('hidden'), document.getElementById('orderCancel').classList.contains('hidden') ? '' : 'Cancel 2', document.getElementById('orderSave').textContent]")
        flow2 = t.js("() => { const o = document.getElementById('orderOverlay'), s = o.querySelector('.sheet').getBoundingClientRect(); return [o.querySelector('h3').textContent, [...o.querySelectorAll('#orderSteps .cs-step')].map(b => [b.dataset.full, b.classList.contains('on')]), o.querySelectorAll('#orderTop .zw-lane').length, Math.abs(s.width - Math.min(1100, innerWidth * 0.92)) < 2 && Math.abs((s.top + s.bottom) / 2 - innerHeight / 2) < 2]; }")
        check(t, "... the photos are step 1 of the same window: same title and size, the steps at the top right (1 on), the line of the rig on top, and the buttons say where they go", flow == [True, "", "Changes →"] and flow2 == ["Update the rig profile “Test Rig”", [["1 Camera positions", True], ["2 Changes", False], ["3 Alignment", False]], 1, True], (flow, flow2))
        t.redo()
        seen = []
        for _ in range(15):
            time.sleep(0.1); seen.append(t.js("() => document.querySelectorAll('#orderGallery .carousel .frame.flash-move').length"))
        n2 = names(); flashed = max(seen)
        check(t, "... ⌘⇧Z moves the photo again, and its border blinks", n2 == n1 and flashed == 1, (n2, flashed))
        time.sleep(1.2)
        orderVisible = lambda: not t.js("() => document.getElementById('orderOverlay').classList.contains('hidden')")
        t.js("() => document.getElementById('orderSave').click()")
        t.wait(lambda: step() == 0 and not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')") and t.js("() => document.getElementById('rigUpdBody').dataset.photo === '1'"), 20); time.sleep(0.4)
        check(t, "... Next goes back to the changes, with the places found by photo", hidden and step() == 0 and not orderVisible())
        t.undo(); time.sleep(1.0)
        back1 = [orderVisible(), names(), t.js("() => !document.getElementById('orderSteps').classList.contains('hidden')")]
        check(t, "... ⌘Z on step 2 goes back to Reorder cameras, with the photos as they were at Next", back1 == [True, n1, True], back1)
        t.undo()
        seen = []
        for _ in range(12):
            time.sleep(0.1); seen.append(t.js("() => document.querySelectorAll('#orderGallery .carousel .frame.flash-move').length"))
        back2 = [names(), max(seen)]
        check(t, "... the next ⌘Z undoes the photo move there, and the photo blinks where it goes back to", back2 == [n0, 1], back2)
        time.sleep(1.2)
        t.redo(); time.sleep(0.9); t.redo(); time.sleep(1.0)
        check(t, "... ⌘⇧Z goes forward again, to the changes", step() == 0 and not orderVisible() and not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), step())
        gostep(1); time.sleep(0.4)
        kept = t.js("() => [!document.getElementById('orderOverlay').classList.contains('hidden'), !document.getElementById('orderSave').disabled, document.querySelectorAll('#orderGallery .carousel .frame').length]")
        check(t, "... the play speed changed in the photos went back to 1.0x on the way through the other step", spd() == "1.0x", spd())
        check(t, "... 'Find the places by photo again…' goes straight to Reorder cameras, with the photos taken (one click, no new photos)", kept == [True, True, 60] and names() == n1, (kept, names()))
        t.js("() => document.getElementById('orderSave').click()")
        t.wait(lambda: step() == 0 and not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')") and t.js("() => document.getElementById('rigUpdBody').dataset.photo === '1'"), 20); time.sleep(0.4)
        press("Replace “Test Rig”")
        t.wait(lambda: t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), 10)
        time.sleep(3)
        d = api("list")
        check(t, "... Replace saves 'Test Rig' itself with the cameras connected and, every change being on by default, without the two not connected",
              d["current"] == "Test Rig" and next(p for p in d["profiles"] if p["name"] == "Test Rig")["cameras"] == 60 and len(d["profiles"]) == 1, [(p["name"], p["cameras"]) for p in d["profiles"]])
        t.undo(); time.sleep(3)
        d = api("list")
        check(t, "... ⌘Z brings 'Test Rig' back as it was (and opens the window at step 3)", next(p for p in d["profiles"] if p["name"] == "Test Rig")["cameras"] == 27 and step() == 2, [(p["name"], p["cameras"]) for p in d["profiles"]])
        # O alinhamento inteiro dentro da etapa 3 (dono, 2026-12-17): fotos da etapa 1, marcas, Review, e o
        # alinhamento gravado junto com o perfil no Replace
        hitf = lambda l: t.js("(l) => [...document.querySelectorAll('#rigUpdFoot button, #alModeOverlay:not(.hidden) .al-mode-actions button')].find(b => b.textContent === l).click()", l)
        t.js("() => { const c = document.querySelector('.al-mode-card[data-mode=auto]'); if (c && !c.classList.contains('on')) c.click(); }"); time.sleep(0.3)
        use_on = t.js("() => { const b = [...document.querySelectorAll('#rigUpdFoot button, #alModeOverlay:not(.hidden) .al-mode-actions button')].find(x => x.textContent === 'Use the photos of step 1'); return !!b && !b.disabled; }")
        hitf("Use the photos of step 1" if use_on else "Fire")
        t.wait(lambda: alv()["items"] >= 60, 120)
        t.wait(lambda: t.js("() => { const p = document.querySelector('#csAlignMain .ma-row .al-zoom'); return !!p && p.style.backgroundImage.length > 10; }"), 30); time.sleep(2)
        m2 = [alv(), [b[0] for b in foot()], foot()[-1][1]]
        check(t, "... Use the photos of step 1 goes to Mark and aim with the photos already taken (no new shot); the step button says '3 Alignment › Mark and aim' with two dashes; ← Back, Skip alignment, Fire again and Review → (off until the marks are found)",
              use_on and m2[0]["sub"] == "Mark and aim" and m2[0]["prog"] == "10" and not m2[0]["dlg"] and m2[0]["shown"] and m2[1] == ["Cancel", "← Changes", "Skip alignment", "Fire again", "Review →"] and m2[2] is True, (use_on, m2))
        # ← Changes da primeira tela do alinhamento volta ao 2 Changes; o Alignment → de lá abre a janela de escolha com
        # Fire again e Continue, e o Continue segue com as mesmas fotos (dono, 2026-12-18)
        hitf("← Changes"); time.sleep(0.7)
        bk = [step(), alv()["dlg"], alv()["shown"]]
        hitf("Alignment →"); time.sleep(0.7)
        bk2 = [alv()["dlg"], alv()["dfoot"], t.js("() => !!document.querySelector('#csAlignMain .al-behind-box')")]
        t.js("() => [...document.querySelectorAll('#alModeOverlay .al-mode-actions button')].find(b => b.textContent === 'Continue').click()"); time.sleep(0.8)
        check(t, "... ← Changes on the first alignment screen goes back to 2 Changes; Alignment → then opens the choice window (with something to see behind it) with Fire again and Continue, and Continue goes on with the same photos",
              bk == [0, False, False] and bk2 == [True, ["Cancel", "Skip alignment", "Fire again", "Continue"], True] and alv()["sub"] == "Mark and aim" and alv()["items"] > 0, (bk, bk2, alv()))
        order_dir = os.path.join(t.data, "Order photos")
        sess = sorted(x for x in os.listdir(order_dir) if not x.startswith("."))[-1]
        selc = t.js("() => document.querySelector('#csAlignMain .ma-item.sel').dataset.camera")
        fn = [x for x in os.listdir(os.path.join(order_dir, sess)) if "_" + selc + "_IMG_" in x][0]
        centers = _mark_centers(os.path.join(order_dir, sess, fn))
        box = _box_ready(t, "#csAlignMain .ma-row > .al-photo")
        for k in range(3):
            t.page.mouse.click(box["x"] + centers[k][0] * box["width"], box["y"] + centers[k][1] * box["height"]); time.sleep(0.4)
        rev_on = t.wait(lambda: foot()[-1] == ["Review →", False], 120)
        t.page.mouse.move(5, 5); hitf("Review →")
        t.wait(lambda: alv()["sub"] == "Review" and t.js("() => !!document.querySelector('#alignNewSessions .segmented')"), 30); time.sleep(3)
        m3 = [alv(), [b[0] for b in foot()]]
        hitf("Replace “Test Rig”"); time.sleep(0.8)
        warn = [t.js("() => { const ts = [...document.querySelectorAll('.toast')].pop(); return !!ts && /Choose an aspect ratio/.test(ts.textContent); }"), not t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')")]
        check(t, "... Review is the last screen: ← Mark and aim, Replace and Save as new profile… (no Save alignment); with the cameras in different shapes, Replace asks for the aspect ratio first and saves nothing",
              rev_on and m3[0]["sub"] == "Review" and m3[0]["prog"] == "11" and m3[1] == ["Cancel", "← Mark and aim", "Replace “Test Rig”", "Save as new profile…"] and warn == [True, True], (rev_on, m3, warn))
        t.js("() => document.querySelectorAll('.toast').forEach((e) => e.remove())")
        rig_ratio(t, "3:2"); time.sleep(0.5)
        at0 = next((x.get("savedAt") for x in api("list").get("parts", []) if x["key"] == "alignment"), None)
        hitf("Replace “Test Rig”")
        closed = t.wait(lambda: t.js("() => document.getElementById('rigUpdOverlay').classList.contains('hidden')"), 15)
        time.sleep(4)
        d = api("list")
        part = next((x for x in d.get("parts", []) if x["key"] == "alignment"), {})
        logs = t.js("() => [...document.querySelectorAll('.log-list li')].map((l) => l.textContent)")
        home = t.js("() => [document.getElementById('csAlignMain').parentElement.id, document.getElementById('camSettingsOverlay').classList.contains('hidden')]")
        info = t.js("() => window.alignInfo()")
        check(t, "... Replace saves the profile and, with it, the alignment made in this step (in the Project and in the Alignment part of the profile); the alignment screen goes back to its own window",
              closed and d["current"] == "Test Rig" and next(p for p in d["profiles"] if p["name"] == "Test Rig")["cameras"] == 60 and part.get("status") == "saved" and part.get("savedAt") != at0
              and any("Cameras aligned (60 cameras)" in x and "the rig profile" in x for x in logs) and home == ["csAlign", True] and not d.get("unsaved"), (closed, d["current"], part, at0, home, d.get("unsaved"), d.get("unsavedWhy"), info, logs[:4]))
    finally:
        t.env.pop("STILLPOINT_FAKE_RIG_DEMO", None)
        if _photos_was is None: t.env.pop("STILLPOINT_FAKE_PHOTOS", None)
        else: t.env["STILLPOINT_FAKE_PHOTOS"] = _photos_was
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.js("() => document.getElementById('rigUpdOverlay').classList.add('hidden')")
        for n in ("Test Rig", "Test Rig 2"):
            api("delete", n)
        for f in ("stillpoint-rig.json", "stillpoint-rig-hidden.txt", "stillpoint-rig-profile.txt"):
            try:
                os.remove(os.path.join(t.project, f))
            except OSError:
                pass
        t.restart_app()
        t.dismiss()


def scenario_rig_profile(t, name, photos):
    line("\n== 31. Rig profiles: camera order, camera settings and alignment saved under a name, outside the projects")
    rig_file = os.path.join(t.project, "stillpoint-rig.json")
    def rig():
        try:
            with open(rig_file) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}
    iso = lambda serial: next((c for c in rig().get("cameras", []) if c["serial"] == serial), {"settings": {}})["settings"].get("iso", {}).get("value")
    on_screen = lambda: t.js("() => [...document.querySelectorAll('li.camera:not(.rig-miss-row)')].map(li => (li.textContent.match(/(SL3|T7)_\\d+/) || [''])[0])")
    api = lambda *args: t.js("(args) => window.rigProfile(...args)", list(args))
    part = lambda d, key: next(p for p in d["parts"] if p["key"] == key)
    button = lambda: t.js("() => [document.getElementById('rigProfileName').textContent, document.getElementById('rigProfileState').textContent, document.getElementById('rigProfileBtn').disabled]")
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env.pop("STILLPOINT_FAKE_SMALL", None)
    # O rig do projeto começa limpo: os cenários anteriores deixam nele câmeras (até 200) que não estão ligadas aqui
    for f in ("stillpoint-rig.json", "stillpoint-rig-hidden.txt", "stillpoint-rig-profile.txt"):
        try:
            os.remove(os.path.join(t.project, f))
        except OSError:
            pass
    t.restart_app()
    t.dismiss()
    t.wait(lambda: len(rig().get("cameras", [])) >= 4 and not button()[2], 20)
    for old in api("list")["profiles"]:
        api("delete", old["name"])
    d = api("none")
    check(t, "rig profile: with a project open and no profile, the selector in the Cameras panel says 'No rig profile'",
          d["hasProject"] and d["current"] == "" and button()[0] == "No rig profile" and not button()[2], (d, button()))
    refresh = lambda: t.js("() => window.onCoreEvent({ type: 'rigProfilesChanged' })")  # (o teste chama o app direto; a página confere de novo)
    t.js("() => window.setOrder('SL3_1', 'T7_1', 'SL3_2', 'T7_2')")
    t.wait(lambda: rig().get("order", [])[:4] == ["fake1", "fake2", "fake3", "fake4"], 10)
    time.sleep(1.5)  # (a ordem já podia ser essa: dar tempo de o pedido terminar antes do seguinte)
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '100')")
    t.wait(lambda: iso("fake1") == 100, 10)
    d = api("new", "Test rig")
    refresh()
    t.wait(lambda: button()[0] == "Test rig", 5)
    check(t, "... 'New profile' saves the order and the settings of the project (no alignment yet: that part stays out) and the profile is in use",
          d["current"] == "Test rig" and part(d, "order")["status"] == "saved" and part(d, "settings")["status"] == "saved" and part(d, "alignment")["status"] == "none"
          and [p["name"] for p in d["profiles"]] == ["Test rig"] and button()[:2] == ["Test rig", ""], (d, button()))
    check(t, "... a name already taken is refused", api("new", "Test rig")["error"] != "" and len(api("list")["profiles"]) == 1)
    # O Project muda: o perfil fica como estava e a parte aparece como "changed"
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '400')")
    t.wait(lambda: iso("fake1") == 400, 10)
    t.wait(lambda: button()[1] == "● unsaved", 6)
    d = api("list")
    check(t, "... a setting changed on the cameras does not change the profile: the part shows 'not saved' and the selector '● unsaved'",
          part(d, "settings")["status"] == "changed" and part(d, "order")["status"] == "saved" and button()[1] == "● unsaved", (d["parts"], button()))
    # O menu (variação C): os perfis à esquerda, as partes à direita
    t.js("() => document.getElementById('rigProfileBtn').click()")
    t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu .rig-prof-part')"), 5)
    menu = t.js("() => { const m = document.querySelector('.rig-profile-menu'), r = m.getBoundingClientRect(); return { items: [...m.querySelectorAll('.rig-prof-item')].map(i => i.textContent + (i.parentElement.classList.contains('on') ? '*' : '')), parts: [...m.querySelectorAll('.rig-prof-part')].map(p => p.className.replace('rig-prof-part ', '') + ':' + p.querySelector('b').textContent + ':' + [...p.querySelectorAll('.rig-prof-act')].map(b => b.textContent + (b.disabled ? '(off)' : '')).join('/')), fits: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, cols: getComputedStyle(m).gridTemplateColumns.split(' ').length }; }")
    t.shot("rig-profile-menu")
    check(t, "... the menu has the profiles on the left and the three parts of the profile in use on the right, each with its own buttons ('Overwrite' only on a part that changed)",
          len(menu["items"]) == 1 and re.match(r"^Test rig\d+ cameras · in use\*$", menu["items"][0]) and menu["parts"] == ["saved:Camera order:Remove", "changed:Camera settings:Save changes/Remove", "none:Camera alignment:Save(off)"]
          and menu["fits"] and menu["cols"] == 2, menu)
    t.js("() => document.querySelector('.rig-profile-menu .rig-prof-part.changed .rig-prof-act').click()")
    t.wait(lambda: part(api("list"), "settings")["status"] == "saved", 5)
    t.wait(lambda: button()[1] == "", 5)
    check(t, "... 'Overwrite' on the changed part takes the project's settings into the profile; nothing is 'changed' any more",
          part(api("list"), "settings")["status"] == "saved" and button()[1] == "")
    # O menu continua aberto e o segundo clique também vale (retorno do dono: fechava e não fazia nada)
    click_in = "() => { const m = document.querySelector('.rig-profile-menu'); const b = [...[...m.querySelectorAll('.rig-prof-part')][0].querySelectorAll('.rig-prof-act')].pop(); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); }"
    t.js(click_in)
    t.wait(lambda: part(api("list"), "order")["status"] == "none", 5)
    still = t.js("() => !!document.querySelector('.rig-profile-menu')")
    t.js("() => { const m = document.querySelector('.rig-profile-menu'); const b = [...m.querySelectorAll('.rig-prof-part')][0].querySelector('.rig-prof-act'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); }")
    t.wait(lambda: part(api("list"), "order")["status"] == "saved", 5)
    check(t, "... the menu stays open after an action, and the next click in it works too ('Remove', then 'Save' on the same part)",
          still and t.js("() => !!document.querySelector('.rig-profile-menu')") and part(api("list"), "order")["status"] == "saved", (still, api("list")["parts"]))
    icons = t.js("() => { const m = document.querySelector('.rig-profile-menu'); return [[...m.querySelectorAll('.rig-prof-row')].map(r => [...r.querySelectorAll('.rig-prof-icon')].map(b => b.getAttribute('aria-label')).join('|')), [...m.querySelectorAll('button')].filter(b => /Rename profile|Delete profile/.test(b.textContent)).length]; }")
    check(t, "... each profile has its own rename, duplicate and delete icons; there are no 'Rename profile…' and 'Delete profile…' buttons any more",
          icons == [['Rename "Test rig"|Duplicate "Test rig"|Delete "Test rig"'], 0], icons)
    # Teclado: cinco colunas; Tab passa de uma para a outra, ↑ e ↓ andam dentro dela
    focus = lambda: t.js("() => { const a = document.activeElement; return a && a.closest('.rig-profile-menu') ? a.dataset.col + ':' + (a.getAttribute('aria-label') || a.textContent) : ''; }")
    seen = []
    t.js("() => document.getElementById('rigProfileBtn').focus()")
    if t.js("() => !!document.querySelector('.rig-profile-menu')"): t.page.keyboard.press("Enter"); time.sleep(0.4)
    t.js("() => { document.documentElement.classList.remove('kbd-focus'); document.getElementById('rigProfileBtn').focus(); }")
    t.page.keyboard.press("Enter"); time.sleep(0.6)
    seen.append(focus())
    for _ in range(5):
        t.page.keyboard.press("Tab"); seen.append(focus())
    t.page.keyboard.press("ArrowDown"); seen.append(focus())
    bg = t.js("() => getComputedStyle(document.activeElement).backgroundColor")
    t.page.keyboard.press("Tab"); seen.append(focus())
    t.page.keyboard.press("Shift+Tab"); seen.append(focus())
    check(t, "... keyboard: Enter on the selector opens the menu on '+ New profile…'; Tab goes one column at a time (profiles, rename, duplicate, delete, Overwrite, Remove or Save) and round again; the arrows move inside the column",
          seen[0] == 'n:+ New profile…' and seen[1].startswith('0:Test rig') and seen[2:] == ['1:Rename "Test rig"', '1d:Duplicate "Test rig"', '2:Delete "Test rig"', '4:Remove', '4:Remove', 'n:+ New profile…', '4:Remove'], seen)
    check(t, "... an arrow at the end of a column leaves the focus where it is, without changing its background", bg in ("rgba(0, 0, 0, 0)", "transparent"), bg)
    icon = t.js("() => { const b = document.querySelector('.rig-profile-menu .rig-prof-icon'), r = b.getBoundingClientRect(), s = b.querySelector('svg').getBoundingClientRect(); return [Math.abs((s.left + s.right) / 2 - (r.left + r.right) / 2), Math.abs((s.top + s.bottom) / 2 - (r.top + r.bottom) / 2)]; }")
    check(t, "... the rename and delete icons sit in the middle of their squares", icon[0] < 1 and icon[1] < 1, icon)
    # Renomear para um nome que já existe, ou com um caractere que não pode: a caixa não deixa
    api("new", "Other rig", "blank"); api("use", "Test rig"); refresh()
    t.wait(lambda: t.js("() => document.querySelectorAll('.rig-profile-menu .rig-prof-row').length === 2"), 5)
    t.js("() => document.querySelector('.rig-profile-menu .rig-prof-row.on .rig-prof-icon.edit').click()")
    def try_name(v):
        t.js("(v) => { const i = document.getElementById('promptInput'); i.value = v; document.getElementById('promptOk').click(); }", v)
        time.sleep(0.4)
        return t.js("() => [!document.getElementById('promptOverlay').classList.contains('hidden'), document.getElementById('promptError').textContent]")
    r1, r2 = try_name("other RIG"), try_name("a/b")
    check(t, "... renaming to a name that another profile has (any letter case), or with a character a folder cannot have, is refused in the box",
          r1 == [True, "There is already a profile with that name."] and r2[0] and "cannot have" in r2[1] and api("list")["current"] == "Test rig", (r1, r2))
    # O Esc na caixa do nome fecha a caixa; o menu continua aberto por baixo (fechava o menu e deixava a caixa)
    t.js("() => document.getElementById('promptInput').focus()")
    t.page.keyboard.press("Escape")
    time.sleep(0.4)
    time.sleep(0.3)
    esc = t.js("() => [document.getElementById('promptOverlay').classList.contains('hidden'), !!document.querySelector('.rig-profile-menu'), document.activeElement.getAttribute('aria-label') || document.activeElement.textContent]")
    check(t, "... Esc in the rename box closes the box, leaves the menu open and puts the focus back where it was (the rename icon)", esc == [True, True, 'Rename "Test rig"'], esc)
    t.page.keyboard.press("Enter"); time.sleep(0.4)
    t.page.keyboard.press("Tab"); t.page.keyboard.press("Tab"); time.sleep(0.3)
    tabbed = t.js("() => [!document.getElementById('promptOverlay').classList.contains('hidden'), !!document.querySelector('.rig-profile-menu'), !!document.activeElement.closest('#promptOverlay')]")
    check(t, "... Tab inside a box over the menu moves inside the box and does not close the menu", tabbed == [True, True, True], tabbed)
    t.page.keyboard.press("Escape"); time.sleep(0.3)
    api("delete", "Other rig"); refresh()
    t.wait(lambda: t.js("() => document.querySelectorAll('.rig-profile-menu .rig-prof-row').length === 1"), 5)
    undo = lambda: t.page.keyboard.press("Control+z")
    redo = lambda: t.page.keyboard.press("Control+Shift+z")
    undo()
    t.wait(lambda: part(api("list"), "order")["status"] == "none", 5)
    u1 = part(api("list"), "order")["status"]
    redo()
    t.wait(lambda: part(api("list"), "order")["status"] == "saved", 5)
    check(t, "... Ctrl+Z takes the last change of the profile back, and Ctrl+Shift+Z makes it again", u1 == "none" and part(api("list"), "order")["status"] == "saved", u1)
    t.js("() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
    check(t, "... a click outside closes the menu", not t.js("() => !!document.querySelector('.rig-profile-menu')"))
    # Um segundo perfil, com outra ordem e outro ISO; depois, carregar o primeiro de volta
    t.js("() => window.setOrder('T7_1', 'SL3_1', 'SL3_2', 'T7_2')")
    t.wait(lambda: rig().get("order", [])[:2] == ["fake2", "fake1"], 10)
    time.sleep(1.0)
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '800')")
    t.wait(lambda: iso("fake1") == 800, 10)
    d = api("new", "Second rig")
    refresh()
    check(t, "... a second profile is saved from the project as it is now, and becomes the one in use",
          d["current"] == "Second rig" and [p["name"] for p in d["profiles"]] == ["Second rig", "Test rig"] and all(part(d, k)["status"] == "saved" for k in ("order", "settings")), d)
    t.js("() => document.getElementById('rigProfileBtn').click()")
    t.wait(lambda: t.js("() => document.querySelectorAll('.rig-profile-menu .rig-prof-item').length === 2"), 5)
    t.js("() => [...document.querySelectorAll('.rig-profile-menu .rig-prof-item')].find(i => i.textContent.startsWith('Test rig')).click()")
    t.wait(lambda: t.dialog_title().startswith("Load rig profile"), 5)
    asked = (t.dialog_title(), iso("fake1"), api("list")["current"])
    check(t, "... clicking another profile asks before loading it; until the answer nothing changes",
          asked[0] == 'Load rig profile "Test rig"?' and asked[1] == 800 and asked[2] == "Second rig", asked)
    t.js("() => [...document.querySelectorAll('#dialogActions button')].find(b => b.textContent === 'Load profile').click()")
    t.wait(lambda: iso("fake1") == 400 and on_screen()[:2] == ["SL3_1", "T7_1"], 20)
    time.sleep(1.0)
    d = api("list")
    check(t, "... 'Load profile' loads all of it: the cameras get its order and its settings, it becomes the one in use, and the menu stays open",
          iso("fake1") == 400 and on_screen()[:4] == ["SL3_1", "T7_1", "SL3_2", "T7_2"] and d["current"] == "Test rig" and all(part(d, k)["status"] == "saved" for k in ("order", "settings"))
          and t.dialog_title() != "The cameras are not as this project left them" and t.js("() => !!document.querySelector('.rig-profile-menu')"), (iso("fake1"), on_screen(), d))
    t.js("() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
    t.dismiss()
    undo()
    t.wait(lambda: iso("fake1") == 800 and on_screen()[:2] == ["T7_1", "SL3_1"], 20)
    time.sleep(1.0)
    d = api("list")
    check(t, "... Ctrl+Z after loading: the cameras and the project go back to the order and the settings of before, and so does the profile in use",
          iso("fake1") == 800 and on_screen()[:2] == ["T7_1", "SL3_1"] and d["current"] == "Second rig", (iso("fake1"), on_screen(), d["current"]))
    redo()
    t.wait(lambda: iso("fake1") == 400 and on_screen()[:2] == ["SL3_1", "T7_1"], 20)
    time.sleep(1.0)
    check(t, "... and Ctrl+Shift+Z loads the profile again", iso("fake1") == 400 and api("list")["current"] == "Test rig", (iso("fake1"), api("list")["current"]))
    d = api("new", "Empty rig", "blank")
    check(t, "... a blank profile starts with no part", d["current"] == "Empty rig" and all(p["status"] == "none" for p in d["parts"]), d["parts"])
    api("delete", "Empty rig")
    d = api("use", "Test rig")
    # Retirar uma parte, renomear, apagar
    d = api("remove", "settings")
    check(t, "... 'Remove' takes one part out of the profile and leaves the others", part(d, "settings")["status"] == "none" and part(d, "order")["status"] == "saved", d["parts"])
    d = api("rename", "Studio rig")
    refresh()
    t.wait(lambda: button()[0] == "Studio rig", 5)
    check(t, "... the profile can be renamed", d["current"] == "Studio rig" and [p["name"] for p in d["profiles"]] == ["Second rig", "Studio rig"] and button()[0] == "Studio rig", (d, button()))
    d = api("delete", "Studio rig")
    api("delete", "Second rig")
    refresh()
    t.wait(lambda: button()[0] == "No rig profile", 5)
    check(t, "... deleting the profile in use leaves the project with no profile; the cameras and the project stay as they are",
          d["current"] == "" and api("list")["profiles"] == [] and button()[0] == "No rig profile" and iso("fake1") == 400, (d, button()))


    # ---- Caminho 1 (decisão do dono, 2026-11-28): o rig mora no perfil; o projeto só lembra qual usa ----
    dlg_buttons = lambda: t.js("() => [...document.querySelectorAll('#dialogActions button')].map(b => b.textContent)")
    dlg_click = lambda label: t.js("(l) => [...document.querySelectorAll('#dialogActions button')].find(b => b.textContent === l).click()", label)
    t.js("() => window.setOrder('SL3_1', 'T7_1', 'SL3_2', 'T7_2')")
    t.wait(lambda: rig().get("order", [])[:4] == ["fake1", "fake2", "fake3", "fake4"], 10)
    time.sleep(1.0)
    api("new", "Path rig"); api("new", "Other path rig", "blank"); api("use", "Path rig"); refresh()
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '1600')")
    t.wait(lambda: button()[1] == "● unsaved", 10)
    t.js("() => document.getElementById('rigProfileBtn').click()")
    t.wait(lambda: t.js("() => document.querySelectorAll('.rig-profile-menu .rig-prof-row').length === 2"), 5)
    pick_other = "() => [...document.querySelectorAll('.rig-profile-menu .rig-prof-item')].find(i => i.textContent.startsWith('Other path rig')).click()"
    t.js(pick_other)
    t.wait(lambda: (t.dialog_title() or "").startswith("Save the changes"), 5)
    asked = (t.dialog_title(), dlg_buttons())
    check(t, "path 1: with unsaved changes, loading another profile first asks to save them (Cancel · Don't save · Save and go on)",
          asked == ('Save the changes to "Path rig"?', ["Cancel", "Don't save", "Save and go on"]), asked)
    dlg_click("Cancel")
    time.sleep(0.5)
    check(t, "... Cancel: nothing changes, the profile still has unsaved changes", api("list")["current"] == "Path rig" and button()[1] == "● unsaved")
    t.js(pick_other)
    t.wait(lambda: (t.dialog_title() or "").startswith("Save the changes"), 5)
    dlg_click("Save and go on")
    t.wait(lambda: api("list")["current"] == "Other path rig", 10)
    api("use", "Path rig"); refresh()
    time.sleep(0.6)
    d = api("list")
    check(t, "... Save and go on: the changes are saved in the profile, then the other profile is loaded",
          d["current"] == "Path rig" and part(d, "settings")["status"] == "saved" and not d["unsaved"], d["parts"])
    # Fechar o programa com mudanças não salvas: a mesma pergunta antes
    t.js("() => window.setCameraSetting('SL3_1', 'iso', '800')")
    t.wait(lambda: button()[1] == "● unsaved", 10)
    t.js("() => window.onCoreEvent({ type: 'confirmExit', unsavedSessions: 0, rigUnsaved: 'Path rig' })")
    t.wait(lambda: (t.dialog_title() or "").startswith("Save the changes"), 5)
    text = t.js("() => document.getElementById('dialogText').textContent")
    check(t, "... closing Stillpoint with unsaved changes asks the same, before closing", "Stillpoint closes" in text, text)
    dlg_click("Cancel")
    time.sleep(0.4)
    api("save", "settings"); refresh()
    # Abrir com uma câmera do perfil desligada: a janela das câmeras (T4) e o grupo no topo da lista (T5)
    t.env["STILLPOINT_FAKE_CAMERAS"] = "3"
    t.restart_app()
    t.wait(lambda: (t.dialog_title() or "").startswith("The cameras changed since"), 25)
    win = t.js("() => [document.getElementById('dialogTitle').textContent, [...document.querySelectorAll('#dialogOverlay .rig-cams-group')].map(g => g.className.replace('rig-cams-group ', '') + ':' + [...g.querySelectorAll('.rig-miss-cam')].map(c => c.textContent).join(','))]")
    cell = t.js("() => [...document.querySelectorAll('#dialogOverlay td.diff')].map(td => td.textContent)")
    check(t, "... and the grid of the settings that differ from the profile (how the camera is now, how the profile has it)", "400800" in cell or "100800" in cell or any(c.endswith("800") and len(c) > 3 for c in cell), cell)
    check(t, "path 1: opening with a camera of the profile not connected shows the cameras window: the ones connected, and the one not connected",
          win[0] == 'The cameras changed since "Path rig" was saved' and win[1][0] == "ok:01SL3_1,02T7_1,03SL3_2" and win[1][1].startswith("gone:04T7_2"), win)
    t.shot("path1-cameras-window")
    labels = dlg_buttons()
    dlg_click("Apply the profile settings" if "Apply the profile settings" in labels else "OK")
    time.sleep(1.5)
    t.dismiss()
    # Conferir de novo com as mesmas câmeras faltando não pergunta de novo (loop do vídeo do dono, 2026-12-01)
    t.js("() => window.rigCheck()")
    time.sleep(3)
    again = t.dialog_title()
    check(t, "... checking again with the same cameras missing does not show the window again", not again, again)
    t.dismiss()
    refresh()
    t.wait(lambda: t.js("() => !!document.querySelector('.rig-group-miss')"), 10)
    closed = t.js("() => [document.querySelectorAll('li.rig-miss-row').length, document.querySelector('.rig-group-miss .rig-miss-toggle').getAttribute('aria-expanded')]")
    check(t, "... the group starts closed, with the square arrow to open it (G1)", closed == [0, "false"], closed)
    t.js("() => document.querySelector('.rig-group-miss .rig-miss-toggle').click()")
    t.wait(lambda: t.js("() => document.querySelectorAll('li.rig-miss-row').length > 0"), 5)
    grp = t.js("() => [document.querySelector('.rig-miss-head .rig-miss-toggle').textContent, [...document.querySelectorAll('li.rig-miss-row')].map(li => li.textContent.match(/T7_2|SL3_\\d|T7_\\d/)[0]), document.querySelector('#cameraList').firstElementChild.classList.contains('rig-miss-head')]")
    check(t, "... at the top of the camera list, the group of the profile's cameras that are not connected",
          grp[0].startswith("In the profile, not connected · ") and grp[1][0] == "T7_2" and grp[2], grp)
    t.shot("path1-missing-group")
    gone = lambda: not t.js("() => !!document.querySelector('.rig-miss-head')")
    inrig = lambda: any(c["name"] == "T7_2" for c in api("list")["rigCameras"])
    t.js("() => document.querySelector('li.rig-miss-row .rig-miss-one').click()")
    t.wait(gone, 10)
    d = api("list")
    check(t, "... 'Remove' on a camera takes it out of the rig and the profile shows unsaved",
          gone() and not inrig() and d["unsaved"], (d["unsaved"], d["rigCameras"]))
    t.page.mouse.click(5, 5)
    t.page.keyboard.press("Control+z")
    t.wait(lambda: not gone(), 10)
    back = inrig()
    t.page.keyboard.press("Control+Shift+z")
    t.wait(gone, 10)
    check(t, "... Ctrl+Z brings it back to the rig, and redo takes it out again", back and gone() and not inrig(), back)
    t.page.keyboard.press("Control+z")
    t.wait(lambda: not gone(), 10)
    t.js("() => document.querySelector('.rig-miss-head .rig-miss-all').click()")
    t.wait(gone, 10)
    check(t, "... 'Remove all' does the same for the whole group", gone() and not inrig() and api("list")["unsaved"], api("list")["rigCameras"])
    # Overwrite de uma parte depois do Remove: a câmera tirada do rig sai do perfil e a parte fica "saved" (bug, 2026-12-08)
    cur = api("list")["current"]
    keep = api("export", cur)["blob"]
    pst0 = {p["key"]: p["status"] for p in api("list")["parts"]}
    check(t, "... after Remove, only Camera order shows 'not saved' (Camera settings does not count the removed camera)", pst0.get("order") == "changed" and pst0.get("settings") != "changed", pst0)
    api("save", "order")
    pst = {p["key"]: p["status"] for p in api("list")["parts"]}
    check(t, "... after Remove, Overwrite of Camera order saves it: the part is no longer 'not saved'", pst.get("order") == "saved", pst)
    api("import", cur, keep)   # (o resto do cenário segue com o perfil como estava)
    # A câmera tirada do rig que volta a ligar é reconhecida de novo (entra no rig como nova)
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.restart_app()
    t.dismiss()
    t.wait(lambda: len(rig().get("cameras", [])) >= 4, 20)
    check(t, "... when that camera connects again the program recognises it again", any(c.get("name") == "T7_2" for c in rig().get("cameras", [])), rig().get("cameras"))
    # Câmera ligada que não está no perfil: grupo verde, fechado, com NEW em cada uma (G1, 2026-12-03)
    t.env["STILLPOINT_FAKE_CAMERAS"] = "5"
    t.restart_app()
    t.wait(lambda: t.dialog_title(), 15); t.dismiss()
    t.wait(lambda: t.js("() => !!document.querySelector('.rig-group-new')"), 15)
    t.js("() => document.querySelector('.rig-group-new .rig-miss-toggle').click()")
    t.wait(lambda: t.js("() => document.querySelectorAll('li.rig-new-row').length > 0"), 5)
    g = t.js("() => [document.querySelector('.rig-group-new .rig-miss-toggle').textContent, [...document.querySelectorAll('li.rig-new-row')].map(li => li.querySelector('.camera-meta span').textContent + '|' + li.querySelector('.rig-new-tag').textContent), !!document.querySelector('.rig-group-new .rig-miss-all')]")
    check(t, "... a connected camera that is not in the profile shows in the green group, with New, and the group has no Remove all",
          g[0] == "Connected, not in the profile · 1" and len(g[1]) == 1 and g[1][0].endswith("|New") and not g[2], g)
    eq = t.js("() => { const b = document.getElementById('rigProfileEquip'); return [b.classList.contains('hidden'), b.querySelector('.eq-new') ? b.querySelector('.eq-new').textContent : '', (b.dataset.itip || '').startsWith('The cameras connected are not the ones in this rig profile')]; }")
    check(t, "... next to the profile name, +1 in green for the camera not in the profile, with the tip (E2)", eq == [False, "+1", True], eq)
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.restart_app()
    # Segundo clique no seletor fecha o menu (pedido do dono, 2026-12-01). (A janela das câmeras pode chegar um pouco
    # depois de religar: fecha antes de clicar)
    t.wait(lambda: t.dialog_title(), 4)
    t.dismiss()
    t.wait(lambda: t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden')"), 10)
    t.page.click("#rigProfileBtn")
    t.wait(lambda: t.js("() => !!document.querySelector('.rig-profile-menu')"), 5)
    t.page.click("#rigProfileBtn")
    time.sleep(0.5)
    check(t, "... a second click on the rig profile selector closes the menu", not t.js("() => !!document.querySelector('.rig-profile-menu')"))
    # Projeto antigo, com o rig dele e sem perfil: oferece salvar o rig como perfil (T3)
    api("none")
    t.restart_app()
    t.dismiss()
    t.js("() => { window.stillpointNoRigOffer = false; window.onCoreEvent({ type: 'rigProfilesChanged' }); }")
    # (o aviso do rig do projeto, se vier, aparece antes; a oferta espera ele ser respondido)
    t.wait(lambda: t.dialog_title() in ("This project keeps its own rig", "The cameras are not as this project left them"), 15)
    if t.dialog_title() == "The cameras are not as this project left them":
        dlg_click("Keep the cameras as they are")
    t.wait(lambda: t.dialog_title() == "This project keeps its own rig", 10)
    check(t, "path 1: a project with its own rig and no profile offers to save the rig as a profile (Not now · Save as a rig profile…)",
          t.dialog_title() == "This project keeps its own rig" and dlg_buttons() == ["Not now", "Save as a rig profile…"], (t.dialog_title(), dlg_buttons()))
    dlg_click("Not now")
    # Lixeira dos perfis (2026-12-20): o perfil apagado vai para a Trash e volta de lá (pelo Restore e pelo undo do app)
    tl = lambda: [i for i in t.js("() => window.trashList()")["items"] if i.get("isRig") and not i.get("restored")]
    ghosts = lambda: [i["session"] for i in t.js("() => window.trashList()")["items"] if i.get("isRig") and i.get("restored")]
    t.js("() => window.trashEmpty()")
    api("delete", "Path rig"); refresh(); time.sleep(0.4)
    one = tl()
    names = lambda: [p["name"] for p in api("list")["profiles"]]
    check(t, "rig profile trash: a deleted profile leaves the list and shows in the Trash as one item (id rig/…, its name, its cameras)",
          len(one) == 1 and one[0]["id"].startswith("rig/") and one[0]["session"] == "Path rig" and "Path rig" not in names(), (one, names()))
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.8)
    row = t.js("() => { const li = [...document.querySelectorAll('#trashList li.trash-row')].find(l => l.dataset.id.startsWith('rig/')); return li ? [li.querySelector('.trash-main b').textContent, li.querySelector('.trash-main small').textContent, [...li.querySelectorAll('button')].map(b => b.textContent)] : null; }")
    check(t, "rig profile trash: the Trash window shows the profile by its name, as 'Rig profile · n cameras', with Restore",
          bool(row) and row[0] == "Path rig" and row[1].startswith("Rig profile · ") and "Restore" in row[2], row)
    t.js("() => { const li = [...document.querySelectorAll('#trashList li.trash-row')].find(l => l.dataset.id.startsWith('rig/')); [...li.querySelectorAll('button')].find(b => b.textContent === 'Restore').click(); }")
    back = t.wait(lambda: "Path rig" in names() and not tl(), 5)
    check(t, "rig profile trash: Restore puts the profile back in the list and takes it out of the Trash", back, (names(), tl()))
    t.page.keyboard.press("Escape"); time.sleep(0.4)
    api("new", "Twin"); api("delete", "Twin"); api("new", "Twin")
    # Nome já em uso: o programa pergunta (Replace · Keep both); o desfazer devolve tudo como estava (decisão do dono, 2026-12-20)
    row_btn = lambda txt, label: t.js("(a) => { const li = [...document.querySelectorAll('#trashList li.trash-row')].find(l => l.dataset.id.startsWith('rig/') && l.querySelector('.trash-main b').textContent === a[0]); const b = li && [...li.querySelectorAll('button')].find(x => x.textContent === a[1]); if (!b) return false; b.click(); return true; }", [txt, label])
    twin_id = tl()[0]["id"]
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.8)
    row_btn("Twin", "Restore"); time.sleep(0.6)
    ask = (t.dialog_title(), dlg_buttons())
    check(t, "rig profile trash: restoring a profile whose name is taken asks (Cancel · Replace · Keep both)", ask == ('There is already a rig profile "Twin"', ["Cancel", "Replace", "Keep both"]), ask)
    dlg_click("Keep both"); time.sleep(0.8)
    toast = t.js("() => (document.querySelector('.toast') || {}).textContent || ''")
    check(t, "rig profile trash: Keep both brings it back as '<name> 2' and says so", "Twin 2" in names() and "Twin" in names() and not tl() and 'Twin 2' in toast, (names(), tl(), toast))
    t.page.keyboard.press("Escape"); time.sleep(0.4)
    t.page.keyboard.press("Control+z"); time.sleep(1.0)
    after = tl()
    check(t, "rig profile trash: undoing that Restore puts the profile back in the Trash with the name it had there (no '2'), and the list as before",
          "Twin 2" not in names() and "Twin" in names() and len(after) == 1 and after[0]["id"] == twin_id and after[0]["session"] == "Twin", (names(), after))
    r = t.js("(id) => window.trashRestore(id, 'replace')", twin_id)
    after = tl()
    check(t, "rig profile trash: Replace sends the profile that was in the list to the Trash and the restored one takes the name",
          r.get("ok") and r.get("name") == "Twin" and names().count("Twin") == 1 and "Twin 2" not in names() and len(after) == 1 and after[0]["id"] == "rig/" + r.get("replaced", ""), (r, names(), after))
    # Uma parte retirada do perfil (Remove) vai para a Trash; apagado o perfil depois, ela fica embaixo dele
    t.js("() => window.trashEmpty()")
    api("use", "Twin"); refresh(); time.sleep(0.3)
    had = [p["key"] for p in api("list")["parts"] if p["status"] != "none"]
    rm = api("remove", "order")
    parts = tl()
    check(t, "rig profile trash: a part removed from the profile (Camera order) goes to the Trash as its own item",
          "order" in had and len(parts) == 1 and parts[0].get("rigPart") == "order" and parts[0]["session"] == "Twin" and rm.get("trashed"), (had, parts))
    time.sleep(1.1)
    api("delete", "Twin"); refresh()
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.8)
    rows = t.js("() => [...document.querySelectorAll('#trashList li.trash-row')].filter(l => l.dataset.id.startsWith('rig/')).map(l => [l.querySelector('.trash-main b').textContent, l.className.match(/lvl\\d/)[0], l.classList.contains('blocked')])")
    check(t, "rig profile trash: with the profile deleted afterwards, the part sits under it (one level in, waiting for the profile)",
          rows == [["Twin", "lvl0", False], ["Camera order", "lvl1", True]], rows)
    # 2026-12-20: "?" ao lado do título com a explicação; a contagem embaixo da lista; irmãos seguidos com a linha emendada
    api("new", "Joined"); api("remove", "settings"); time.sleep(1.1); api("remove", "order"); time.sleep(1.1); api("delete", "Joined"); refresh()
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.3); t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.9)
    lay = t.js("() => { const d = document.querySelector('.trash-dialog'), q = d.querySelector('h3 .trash-help'), sub = d.querySelector('.trash-sub'), list = d.querySelector('#trashList'); const rows = [...list.querySelectorAll('li.trash-row')].filter(l => l.dataset.id.startsWith('rig/')); const j = rows.filter(l => l.classList.contains('join')).map(l => l.querySelector('.trash-main b').textContent); return [!!q && /rows above it/.test(q.dataset.itip), !d.querySelector('.dhint'), sub.getBoundingClientRect().top > list.getBoundingClientRect().bottom - 1, /^Deleted items stay here for 15 days\\. \\d+ items/.test(sub.textContent), j, rows.map(l => l.className.match(/lvl\\d/)[0]).join(' ')]; }")
    check(t, "trash window: the explanation is in a '?' next to the title, the count sits under the list, and consecutive rows of the same level under the same item share one connecting line (and the first one reaches the item above)",
          lay[0] and lay[1] and lay[2] and lay[3] and len(lay[4]) == 3 and lay[5].count("lvl1") == 3, lay)
    first = t.js("() => { const rows = [...document.querySelectorAll('#trashList li.trash-row')].filter(l => l.dataset.id.startsWith('rig/')); const p = rows.find(l => /lvl0/.test(l.className) && l.querySelector('.trash-main b').textContent === 'Joined'), c = rows[rows.indexOf(p) + 1]; const k = p.querySelector('.trash-kind').getBoundingClientRect(), top = c.getBoundingClientRect().top - parseFloat(getComputedStyle(c).getPropertyValue('--join') || '0'); return [Math.abs(top - k.bottom) <= 1.5, getComputedStyle(document.querySelector('.trash-help')).borderTopLeftRadius]; }")
    check(t, "trash window: the connecting line of the first row under an item starts at the frame of that item's icon; the '?' has a round frame", first == [True, "50%"], first)
    # Restore all com partes repetidas do mesmo tipo: volta só a mais recente de cada tipo (decisão do dono, 2026-12-20)
    api("untrash", [i for i in tl() if i["session"] == "Joined" and not i.get("rigPart")][0]["id"][4:]); api("use", "Joined")
    api("save", "order"); time.sleep(1.1); api("remove", "order"); time.sleep(1.1); api("delete", "Joined"); refresh()
    orders = sorted([i for i in tl() if i["session"] == "Joined" and i.get("rigPart") == "order"], key=lambda i: i["deletedAt"])
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.3); t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.9)
    ver = t.js("() => [...document.querySelectorAll('#trashList li.trash-row')].filter(l => l.dataset.id.startsWith('rig/') && l.querySelector('.trash-version')).map(l => [l.querySelector('.trash-main b').childNodes[0].textContent, l.querySelector('.trash-version').textContent, /removed (at|on) /.test(l.querySelector('.trash-main small').textContent)])")
    check(t, "trash window: two versions of the same part show 'Latest' on the most recent and 'Older version' on the other, each with the time it was removed",
          ver == [["Camera order", "Latest", True], ["Camera order", "Older version", True]], ver)
    row_btn("Joined", "Restore"); time.sleep(0.6)
    said = t.js("() => document.getElementById('dialogText').textContent")
    dlg_click("Restore all")
    t.wait(lambda: "Joined" in names() and len([i for i in tl() if i["session"] == "Joined"]) == 1, 8)
    left = [i for i in tl() if i["session"] == "Joined"]
    check(t, "rig profile trash: Restore all with two parts of the same kind brings back only the most recent one; the older stays in the Trash, and no question is asked",
          len(orders) == 2 and "only the most recent comes back" in said and len(left) == 1 and left[0]["id"] == orders[0]["id"] and t.js("() => document.getElementById('dialogOverlay').classList.contains('hidden')"), (orders, said, left))
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.3); t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.9)
    wait_rows = t.js("() => [...document.querySelectorAll('#trashList li.trash-row')].filter(l => /^rig/.test(l.dataset.id)).map(l => [l.querySelector('.trash-main b').childNodes[0].textContent, !!l.querySelector('.trash-restored'), l.className.match(/lvl\\d/)[0], [...l.querySelectorAll('button')].some(b => b.textContent === 'Restore')])")
    check(t, "rig profile trash: after Restore all, the profile stays in the Trash as a 'Restored' row with no buttons and the older part waits under it (as photos under a restored session)",
          ghosts() == ["Joined"] and wait_rows[:2] == [["Joined", True, "lvl0", False], ["Camera order", False, "lvl1", True]], (ghosts(), wait_rows))
    api("delete", "Joined")
    for i in [i for i in tl() if i["session"] == "Joined"]:
        t.js("(id) => window.trashDelete(id)", i["id"])
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.2)
    row_btn("Camera order", "Restore")
    back = t.wait(lambda: "Twin" in names() and not tl(), 6)
    api("use", "Twin")
    st = [p["key"] for p in api("list")["parts"] if p["status"] != "none"]
    check(t, "rig profile trash: Restore on the part brings the profile back too, with the part in it", back and "order" in st, (names(), tl(), st))
    # A parte volta quando o perfil já tem essa parte de novo: o programa pergunta e ela entra por cima, como um Overwrite
    api("remove", "order"); time.sleep(0.3)
    api("save", "order"); refresh()
    pid = tl()[0]["id"]
    t.page.keyboard.press("Escape"); time.sleep(0.3)
    t.js("() => document.querySelector('.trash-bar').click()"); time.sleep(0.8)
    icon_same = t.js("() => { const li = [...document.querySelectorAll('#trashList li.trash-row')].find(l => l.dataset.id.startsWith('rig/')); const a = li.querySelector('.trash-kind svg'), b = document.querySelector('#orderBtn svg'); return !!a && !!b && a.innerHTML === b.innerHTML; }")
    row_btn("Camera order · Twin", "Restore"); time.sleep(0.6)
    ask = (t.dialog_title(), dlg_buttons())
    check(t, "rig profile trash: a part shows the icon of its own button (Reorder cameras); restoring it when the profile has that part again asks first (Cancel · Restore and replace)",
          icon_same and ask == ('The rig profile "Twin" already has a camera order', ["Cancel", "Restore and replace"]), (icon_same, ask))
    dlg_click("Restore and replace"); time.sleep(0.8)
    check(t, "rig profile trash: Restore and replace puts the part in the profile and nothing goes to the Trash (as an Overwrite)", not tl() and "order" in [p["key"] for p in api("list")["parts"] if p["status"] != "none"], tl())
    t.page.keyboard.press("Escape"); time.sleep(0.4)
    t.page.keyboard.press("Control+z"); time.sleep(1.0)
    after = tl()
    check(t, "rig profile trash: undoing it puts the part back in the Trash as it was there", len(after) == 1 and after[0]["id"] == pid and after[0].get("rigPart") == "order", (pid, after))
    api("none")
    for n in ("Path rig", "Other path rig", "Twin", "Twin 2"):
        api("delete", n)
    t.js("() => window.trashEmpty()")
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"


def scenario_resolution(t, name, photos):
    line("\n== 31. Resolution with cameras of different resolutions: Highest camera / Lowest camera")
    import struct
    def tiff_size(path):
        with open(path, "rb") as f:
            d = f.read(4096)
        if d[:4] != b"II*\x00":
            return None
        ifd = struct.unpack_from("<I", d, 4)[0]
        out = {}
        for i in range(struct.unpack_from("<H", d, ifd)[0]):
            tag, typ, count, value = struct.unpack_from("<HHII", d, ifd + 2 + i * 12)
            if tag in (256, 257):
                out[tag] = value
        return out.get(256), out.get(257)
    t.dismiss()
    t.close_export()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
    t.env["STILLPOINT_FAKE_SMALL"] = "4"   # a câmera 04 fotografa a mesma cena com 1200 px de largura (as outras, 1800)
    try:
        t.restart_app()
        t.dismiss()
        errors_before = len(t.errors)
        # (um cenário anterior deixa o Timing em Custom, com dois passos: de volta ao primeiro modo, todas de uma vez)
        t.js("() => { if (document.getElementById('timingAdv').classList.contains('hidden')) document.getElementById('timingToggle').click(); }")
        time.sleep(0.5)
        t.js("() => { const b = document.querySelector('#timingModes button'); if (b && !b.classList.contains('on')) b.click(); }")
        time.sleep(0.5)
        s = t.shoot()
        t.dismiss()
        if not s:
            check(t, "resolution: a new session for this scenario", False, [x["name"] + ":" + str(len(x["photos"])) for x in t.sessions()][-3:])
            return
        o = t.originals(s)
        files = sorted(f for f in os.listdir(o) if f.lower().endswith(".jpg"))
        sizes = [Image.open(os.path.join(o, f)).size for f in files]
        check(t, "resolution: the simulated camera 04 shoots the same scene with fewer pixels", len(sizes) == 4 and sizes[0] == (1800, 1200) and sizes[3] == (1200, 800), sizes)
        def step1():
            if not t.export_open():
                t.page.click("#saveBtn")
                t.wait(lambda: t.export_open(), 5)
                time.sleep(0.6)
            t.js("() => { for (let i = 0; i < 4 && !document.querySelector('#exportSteps .export-step').classList.contains('on'); i += 1) document.getElementById('exportBack').click(); }")
            time.sleep(0.5)
            t.page.click('#exportList li.export-item[data-name="%s"] .folder-date' % s)
            time.sleep(1.2)
        row = lambda: t.js("() => { const r = document.querySelector('#exportSettings #exportResRow'); if (!r) return null; const g = r.querySelector('.res-enlarged'); return { on: [...r.querySelectorAll('.segmented button')].filter(b => b.classList.contains('on')).map(b => b.textContent), all: [...r.querySelectorAll('.segmented button')].map(b => b.textContent), tag: g && !g.classList.contains('hidden') ? g.textContent : '', tip: g ? g.dataset.itip || '' : '', help: !!r.querySelector('.info-tip') }; }")
        crop = lambda: (json.load(open(os.path.join(o, "session.json"))).get("crop") if os.path.exists(os.path.join(o, "session.json")) else None)
        step1()
        t.js("() => [...document.querySelectorAll('#exportSettings .segmented:not(.orient-seg) button')].find(x => x.textContent.trim() === '3:2').click()")
        time.sleep(1.5)
        r = row()
        check(t, "resolution: Export › Framing has the Resolution row, with Highest camera chosen and a ?", bool(r) and r["all"] == ["Highest camera", "Lowest camera"] and r["on"] == ["Highest camera"] and r["help"], r)
        check(t, "... and the amber label says which camera is enlarged and how much", bool(r) and r["tag"] == "Camera 04 enlarged 50%" and "Camera 04: enlarged 50%" in r["tip"], r)
        # A cópia de trabalho do Photoshop sai pelo canvas do programa: pela câmera de maior resolução
        edited_dir = os.path.join(t.project, "Edited", s)
        copy1 = os.path.join(edited_dir, os.path.splitext(files[0])[0] + ".tif")
        def working_copy():
            t.export_edit(s)
            t.js("() => document.activeElement && document.activeElement.blur()")
            t.page.click("#exportSettings .export-strip > li:nth-child(1)")
            time.sleep(0.5)
            t.js("() => { const b = [...document.querySelectorAll('#exportSettings .ps-block button')].find(x => x.textContent.trim().startsWith('Edit photo 01 in Photoshop')); if (b) b.click(); }")
            t.wait(lambda: os.path.exists(copy1), 10)
            time.sleep(0.5)
            size = tiff_size(copy1) if os.path.exists(copy1) else None
            if os.path.exists(copy1):
                os.remove(copy1)
            time.sleep(2.5)
            t.dismiss()
            return size
        hi = working_copy()
        check(t, "resolution: with Highest camera the program's canvas has the size of the larger cameras (1520 × 1013)", hi == (1520, 1013), hi)
        step1()
        t.js("() => [...document.querySelectorAll('#exportSettings #exportResRow .segmented button')].find(b => b.textContent === 'Lowest camera').click()")
        time.sleep(1.5)
        r = row()
        check(t, "resolution: Lowest camera: chosen, the label is gone and the choice is kept with the session", bool(r) and r["on"] == ["Lowest camera"] and r["tag"] == "" and str(crop()).endswith("|low"), (r, crop()))
        lo = working_copy()
        check(t, "resolution: with Lowest camera the program's canvas has the size of the smaller camera (1013 × 675)", lo == (1013, 675), lo)
        step1()
        t.page.keyboard.press("Control+z" if sys.platform != "darwin" else "Meta+z")
        time.sleep(1.5)
        r = row()
        check(t, "resolution: undo brings Highest camera back", bool(r) and r["on"] == ["Highest camera"] and not str(crop()).endswith("|low"), (r, crop()))
        # Framing com tocar e modo teatro (pedido do dono, 2026-11-27): abrindo o Export, a prévia já vem tocando
        t.close_export()
        t.js("() => { window.stillpointQuietPreview = false; }")
        step1()
        sel = lambda: t.js("() => [...document.querySelectorAll('#exportSettings .export-strip > li')].findIndex((li) => li.classList.contains('selected'))")
        seen = set()
        for _ in range(8):
            seen.add(sel()); time.sleep(0.2)
        fr = t.js("() => { const st = document.querySelector('#exportSettings .framing-stage'), top = st.querySelector('.framing-top'); return { order: [...top.children].map((b) => b.classList.contains('framing-align-btn') ? 'align' : b.classList.contains('lent-theater-btn') ? 'theater' : '?'), play: !!st.querySelector('.framing-play'), panel: !!st.querySelector('.stage-ctrls') }; }")
        check(t, "framing: opening the Export, the preview is already playing (the selected thumbnail moves)", len(seen) >= 3, sorted(seen))
        check(t, "framing: Align photos on the left, the theater button next to it, a play button and the play panel for the theater", fr["order"] == ["align", "theater"] and fr["play"] and fr["panel"], fr)
        t.page.click("#exportSettings .framing-stage .framing-play")
        time.sleep(0.5)
        a0 = sel(); time.sleep(0.8)
        check(t, "framing: the play button pauses", sel() == a0, (a0, sel()))
        t.js("() => document.activeElement && document.activeElement.blur()")
        t.page.keyboard.press("Space")
        seen2 = set()
        for _ in range(6):
            seen2.add(sel()); time.sleep(0.2)
        t.page.keyboard.press("Space")
        time.sleep(0.4)
        a1 = sel(); time.sleep(0.7)
        check(t, "framing: the space bar plays and pauses the sequence", len(seen2) >= 2 and sel() == a1, (sorted(seen2), a1, sel()))
        t.page.click("#exportSettings .framing-stage .lent-theater-btn")
        time.sleep(0.8)
        th = t.js("() => { const o = document.getElementById('exportSettings'), st = o.querySelector('.framing-stage'); return { cls: o.classList.contains('theater'), rows: o.querySelector('.export-rows').offsetHeight, ctrls: getComputedStyle(st.querySelector('.stage-ctrls')).display, play: getComputedStyle(st.querySelector('.framing-play')).display }; }")
        check(t, "framing: theater mode hides the options and shows the play panel instead of the play button", th["cls"] and th["rows"] == 0 and th["ctrls"] != "none" and th["play"] == "none", th)
        t.export_edit(s)
        time.sleep(0.8)
        check(t, "framing: the theater of the Framing does not follow to 2 Edit", not t.js("() => document.getElementById('exportSettings').classList.contains('theater')"))
        t.js("() => { window.stillpointQuietPreview = true; }")
        check(t, "resolution: no page errors", len(t.errors) == errors_before, t.errors[errors_before:])
    finally:
        t.close_export()
        del t.env["STILLPOINT_FAKE_SMALL"]
        del t.env["STILLPOINT_FAKE_PHOTOS"]
        t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
        t.restart_app()
        t.dismiss()
    # Regra global das explicações com lista (A + B1, dono 2026-12-11): acima de seis itens a caixa mostra o resumo e a
    # lista inteira abre no clique, com rolagem; até seis, o texto de sempre
    t.js("""() => {
      document.querySelectorAll('#ltTest').forEach((e) => e.remove());
      const c = document.createElement('span'); c.id = 'ltTest'; c.className = 'al-chip al-uneven'; c.textContent = '40 cameras enlarged';
      c.style.cssText = 'position:fixed;left:300px;top:200px;z-index:9000';
      document.body.appendChild(c);
      const items = []; for (let n = 1; n <= 40; n++) items.push({ order: n, value: [44, 39, 36, 34, 31, 27, 26][n % 7] });
      window.stillpointListTip(c, { title: '40 cameras enlarged', unit: '%', explain: 'Why it matters.', items, short: 'short text' });
    }""")
    bx = t.js("() => { const r = document.getElementById('ltTest').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }")
    t.page.mouse.move(bx[0], bx[1]); time.sleep(0.5)
    tipA = t.js("() => { const b = document.querySelector('.itip:not(.hidden)'); if (!b) return null; const r = b.getBoundingClientRect(); return { head: b.querySelector('.list-tip-head').textContent, groups: b.querySelectorAll('.list-tip-groups .v').length, more: /and 1 more/.test(b.textContent), click: /Click to see the list\\./.test(b.textContent), w: Math.round(r.width), h: Math.round(r.height) }; }")
    check(t, "list tip: over six items the box shows the summary (how many, the range, six groups, 'and 1 more', 'Click to see the list.') at its usual width",
          bool(tipA) and tipA["head"] == "40 cameras enlarged, from 26% to 44%" and tipA["groups"] == 6 and tipA["more"] and tipA["click"] and tipA["w"] <= 322 and tipA["h"] < 420, tipA)
    t.page.mouse.click(bx[0], bx[1]); time.sleep(0.5)
    popA = t.js("() => { const b = document.querySelector('.list-pop'); if (!b) return null; const l = b.querySelector('.list-pop-list'), r = b.getBoundingClientRect(); return { rows: l.children.length, first: l.children[0].textContent, scroll: l.scrollHeight > l.clientHeight + 10, inside: r.top >= 0 && r.bottom <= Math.min(innerHeight, document.getElementById('log').getBoundingClientRect().top) && r.right <= innerWidth, tip: !!document.querySelector('.itip:not(.hidden)'), on: document.getElementById('ltTest').classList.contains('pop-open') }; }")
    check(t, "list tip: a click opens the whole list under the tag, largest first, with a scroll, inside the window; the explanation is not on top of it",
          bool(popA) and popA["rows"] == 40 and popA["first"].startswith("Camera 07") and popA["first"].endswith("44%") and popA["scroll"] and popA["inside"] and not popA["tip"] and popA["on"], popA)
    t.js("() => document.querySelectorAll('.list-pop-seg button')[1].click()"); time.sleep(0.3)
    byCam = t.js("() => document.querySelector('.list-pop-list').children[0].textContent")
    t.page.keyboard.press("Escape"); time.sleep(0.4)
    gone = t.js("() => [!!document.querySelector('.list-pop'), document.getElementById('ltTest').classList.contains('pop-open')]")
    check(t, "list tip: By camera sorts by camera; Escape closes the list", byCam.startswith("Camera 01") and gone == [False, False], (byCam, gone))
    t.js("() => { const c = document.getElementById('ltTest'); window.stillpointListTip(c, { title: '3 cameras enlarged', unit: '%', explain: 'x', items: [{ order: 1, value: 30 }, { order: 2, value: 31 }, { order: 3, value: 32 }], short: 'short text' }); }")
    small = t.js("() => { const c = document.getElementById('ltTest'); c.click(); return [c.dataset.itip, !!document.querySelector('.list-pop'), c.classList.contains('has-list')]; }")
    check(t, "list tip: up to six items the box keeps the plain text and nothing opens on a click", small == ["short text", False, False], small)
    t.js("() => document.querySelectorAll('#ltTest').forEach((e) => e.remove())")
    t.page.mouse.move(5, 5)

def scenario_align_marks(t, name, photos):
    line("\n== 20. Automatic alignment: the three marks and the recipe (calculation only, no window yet)")
    prog = os.path.join(BUILD, "AlignMarksTest")
    if not os.path.exists(prog):
        check(t, "the alignment test was built (AlignMarksTest)", False, prog)
        return
    out = subprocess.run([prog], capture_output=True, text=True)
    for ln in out.stdout.splitlines():
        if ln.startswith(("PASS", "FAIL")):
            check(t, "alignment: " + ln[6:].split("   [")[0], ln.startswith("PASS"), ln)

    # Parte 2: as câmeras simuladas entregam fotos de verdade de uma pasta (STILLPOINT_FAKE_PHOTOS)
    folder = os.path.join(t.tmp, "fake-photos")
    os.makedirs(folder, exist_ok=True)
    colors = [(200, 40, 40), (40, 160, 60), (40, 70, 210)]
    for k, c in enumerate(colors):
        Image.new("RGB", (600, 400), c).save(os.path.join(folder, "rig_%02d.JPG" % (k + 1)), quality=90)
    open(os.path.join(folder, ".hidden.jpg"), "w").close()
    open(os.path.join(folder, "notes.txt"), "w").close()
    source = [open(os.path.join(folder, "rig_%02d.JPG" % (k + 1)), "rb").read() for k in range(3)]
    t.dismiss()
    t.env["STILLPOINT_FAKE_CAMERAS"] = "4"
    t.env["STILLPOINT_FAKE_PHOTOS"] = folder
    try:
        t.restart_app()
        t.dismiss()
        s = t.shoot()
        t.dismiss()
        check(t, "fake photos: the shot made a session", bool(s))
        if s:
            o = t.originals(s)
            got = {}
            for f in sorted(os.listdir(o)):
                if f.startswith(".") or f == "session.json":
                    continue
                with open(os.path.join(o, f), "rb") as fh:
                    got[f] = fh.read()
            check(t, "fake photos: one photo per camera, with the extension of the source (.JPG)", len(got) == 4 and all(f.endswith(".JPG") for f in got), sorted(got))
            # A foto segue a câmera (fake1 = SL3_1, fake2 = T7_1, fake3 = SL3_2, fake4 = T7_2), qualquer que seja a ordem
            by_cam = {cam: next((v for f, v in got.items() if "_" + cam + "_IMG_" in f), None) for cam in ("SL3_1", "T7_1", "SL3_2", "T7_2")}
            check(t, "fake photos: camera 1 gets the 1st photo, 2 the 2nd, 3 the 3rd, and 4 starts over from the 1st",
                  [by_cam[c] for c in ("SL3_1", "T7_1", "SL3_2", "T7_2")] == [source[0], source[1], source[2], source[0]], sorted(got))
            check(t, "fake photos: hidden files and files that are not photos are skipped", b"" not in got.values())
        # A cena de mentira com a haste (STILLPOINT_FAKE_PHOTOS=pole): cada câmera vê a haste de um lugar
        t.env["STILLPOINT_FAKE_PHOTOS"] = "pole"
        t.restart_app()
        t.dismiss()
        s = t.shoot()
        t.dismiss()
        if s:
            o = t.originals(s)
            imgs = [Image.open(os.path.join(o, f)).convert("RGB") for f in sorted(os.listdir(o)) if f.lower().endswith(".jpg")]
            # a bola vermelha de cima: bem vermelha, em algum lugar de cada foto
            reds = [sum(1 for (r, g, b) in im.resize((360, 240)).getdata() if r > 150 and g < 80 and b < 80) for im in imgs]
            check(t, "pole scene: each camera delivers a photo of the pole with the marks (1800 px wide)",
                  len(imgs) == 4 and all(im.width == 1800 for im in imgs) and all(r > 5 for r in reds), (len(imgs), reds))
            check(t, "pole scene: each camera sees it from a different place", len({im.tobytes()[:200000] for im in imgs}) == len(imgs))
        else:
            check(t, "pole scene: the shot made a session", False)
    finally:
        del t.env["STILLPOINT_FAKE_PHOTOS"]
        t.restart_app()


def main():
    with sync_playwright() as pw:
        t = T(pw)
        try:
            line("Stillpoint host test · " + time.strftime("%Y-%m-%d %H:%M:%S") + " · data in " + t.tmp)
            first = None
            try:
                first = scenario_open_and_export(t)
            except Exception:  # noqa: BLE001
                check(t, "scenario 1 ran to the end", False, traceback.format_exc(limit=3))
            if first:
                name, photos = first
                only = os.environ.get("STILLPOINT_TEST_ONLY", "")  # para depurar: só os cenários com este nome
                for sc in [x for x in (scenario_cleared, scenario_delete_edit_undo, scenario_photo_delete_restore,
                           scenario_remove_from_collection, scenario_delete_session, scenario_cancel, scenario_rapid_in_lightroom, scenario_crop_before_lightroom,
                           scenario_export_edit, scenario_export_trash, scenario_lightroom_crop, scenario_undo_own_item, scenario_orientation, scenario_selection_kept, scenario_align_undo, scenario_flip, scenario_photoshop, scenario_rig_state, scenario_align_marks, scenario_align_cameras, scenario_align_scene, scenario_camera_tags, scenario_guided_aim, scenario_live_many, scenario_custom_drag, scenario_align_gone, scenario_align_uneven, scenario_align_tools, scenario_align_drag, scenario_align_entry, scenario_resolution, scenario_rig_profile, scenario_rig_new_from, scenario_rig_setup, scenario_rig_setup_undo, scenario_rig_setup_cameras, scenario_work_progress, scenario_rig_update, scenario_rig_ratio, scenario_nested_restore_undo) if any(o in x.__name__ for o in only.split(","))]:  # vários, separados por vírgula
                    try:
                        sc(t, name, photos)
                    except Exception:  # noqa: BLE001
                        check(t, sc.__name__ + " ran to the end", False, traceback.format_exc(limit=3))
            line("\n%d passed, %d failed" % (passed, failed))
            if t.errors:
                line("page errors: " + " | ".join(t.errors[:10]))
            line("\n---- fake Lightroom log ----")
            report.extend(t.lr.log)
        finally:
            t.close()
            report.append("\n---- app stderr (tail) ----")
            try:
                with open(os.path.join(t.tmp, "app-stderr.txt")) as f:
                    report.extend(f.read().splitlines()[-40:])
            except OSError:
                pass
            with open(os.path.join(BUILD, "report.txt"), "w") as f:
                f.write("\n".join(report) + "\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
