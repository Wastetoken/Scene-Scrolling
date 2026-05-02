/**
 * ScrollStudioEditor
 * Drop-in / drop-out visual camera path editor for scroll-driven THREE.js scenes.
 *
 * USAGE:
 *   const editor = new ScrollStudioEditor(pipeline, { ktx2TranscoderPath: '...' });
 *   editor.destroy(); // full teardown — zero leaks
 *
 * PIPELINE CONTRACT:
 *   pipeline.scene, .camera, .renderer
 *   pipeline.chapters[]            — array of chapter objects
 *   pipeline.activeChapterId       — string id of active chapter
 *   pipeline.chapterInstances      — Map<id, THREE.Object3D>
 *   pipeline.curves                — Map<id, { sorted[], posCurve, segments[] }>
 *   pipeline.scroll                — { target: float, offset: float }
 *   pipeline.data                  — serialisable scene data object
 *   pipeline.update(progress)      — advances scene to scroll position
 *   pipeline.updateChapterCurves(chapter)  — rebuilds spline from cameraPath
 *   pipeline.loadData?(data)       — optional: hot-reload from JSON
 *   pipeline.setActiveChapter?(id) — optional: switch active chapter
 *
 * Each chapter.cameraPath[] keyframe shape:
 *   { id, progress, position[3], quaternion[4], target[3], fov,
 *     handleIn[3]?, handleOut[3]?, focusDistance, aperture, bokehScale }
 *
 * KEYBOARD (editor active):
 *   G / R        — translate / rotate mode
 *   Ctrl+Z       — undo  (80-step)
 *   Ctrl+Y       — redo
 *   Delete       — delete selected keyframe
 *   F            — screenshot PNG
 *   Tab          — cycle chapters
 *   Escape       — deselect
 */

class ScrollStudioEditor {

    /* =========================================================================
       CONSTRUCTION
    ========================================================================= */

    constructor(pipeline, options = {}) {
        this.pipeline = pipeline;
        pipeline.editor = this;

        this.opt = {
            ktx2TranscoderPath: options.ktx2TranscoderPath ||
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/libs/basis/',
            gridSize: options.gridSize ?? 60,
            gridDivisions: options.gridDivisions ?? 60,
        };

        this.T = window.THREE;

        this.scene = pipeline.scene;
        this.camera = pipeline.camera;
        this.renderer = pipeline.renderer;

        // ── State ──────────────────────────────────────────────────────────────
        this.isActive = false;
        this.isDirty = false;
        this.activeKf = null;
        this.activeChapter = null;
        this.activeMesh = null;
        this._clipboard = null;
        this._gridOn = false;
        this._showTarget = true;

        // ── Undo / Redo ────────────────────────────────────────────────────────
        this._undoStack = [];
        this._redoStack = [];
        this._MAX_UNDO = 80;
        this._dragSnapshot = null;

        // ── Raycasting ─────────────────────────────────────────────────────────
        this.raycaster = new this.T.Raycaster();
        this.mouse = new this.T.Vector2();

        // ── Shared geometry / materials (created once, never rebuilt) ──────────
        this.boxGeo = new this.T.BoxGeometry(0.3, 0.3, 0.4);
        this.coneGeo = new this.T.ConeGeometry(0.2, 0.4, 8);
        this.coneGeo.rotateX(-Math.PI / 2);
        this.coneGeo.translate(0, 0, -0.4);
        this.handleGeo = new this.T.SphereGeometry(0.1, 12, 12);

        this.matBody = new this.T.MeshBasicMaterial({ color: 0xff4444 });
        this.matBodyDim = new this.T.MeshBasicMaterial({ color: 0x882222 });
        this.matLens = new this.T.MeshBasicMaterial({ color: 0xffff00 });
        this.matLensDim = new this.T.MeshBasicMaterial({ color: 0x777700 });
        this.handleMat = new this.T.MeshBasicMaterial({ color: 0x00ff88 });
        this.linkMat = new this.T.LineBasicMaterial({ color: 0x334433 });
        this.pathMatAct = new this.T.LineBasicMaterial({ color: 0x0055ff });
        this.pathMatDim = new this.T.LineBasicMaterial({ color: 0x223344 });

        // ── Editor scene group ─────────────────────────────────────────────────
        this.editorGroup = new this.T.Group();
        this.editorGroup.visible = false;
        this.scene.add(this.editorGroup);

        this.editorSpheres = [];
        this.pathLines = new Map();
        this._editorLineBufs = []; // disposed on every updateVisuals()

        // ── Event listener registry (for clean removal) ────────────────────────
        this._listeners = [];

        this._initOrbitControls();
        this._initTransformControls();
        this._initProxyCamera();
        this._initTargetGizmo();
        this._initGrid();
        this._buildUI();
        this._bindUIEvents();
        this._bindKeyboard();
        this._bindPointer();
    }


    /* =========================================================================
       THREE ADDON CONTROLS
    ========================================================================= */

    _initOrbitControls() {
        if (!this.T.OrbitControls) return;
        this.orbitControls = new this.T.OrbitControls(this.camera, this.renderer.domElement);
        this.orbitControls.enabled = false;
        this.orbitControls.enableZoom = false; // wheel = page scroll by default
    }

    _initTransformControls() {
        if (!this.T.TransformControls) return;
        this.transformControls = new this.T.TransformControls(this.camera, this.renderer.domElement);
        this.transformControls.enabled = false;

        this._tcOnDrag = (e) => {
            if (this.orbitControls) this.orbitControls.enabled = !e.value;
            if (e.value) {
                this._dragSnapshot = this._snapshot(); // capture before drag
            } else if (this._dragSnapshot) {
                this._pushUndo(this._dragSnapshot);    // commit after drag ends
                this._dragSnapshot = null;
                this._markDirty();
            }
        };
        this._tcOnChange = () => this._onTransformChange();

        this.transformControls.addEventListener('dragging-changed', this._tcOnDrag);
        this.transformControls.addEventListener('change', this._tcOnChange);
        this.scene.add(this.transformControls);
    }

    _initProxyCamera() {
        const bGeo = new this.T.BoxGeometry(0.4, 0.3, 0.55);
        const lGeo = new this.T.ConeGeometry(0.18, 0.38, 8);
        lGeo.rotateX(-Math.PI / 2);
        lGeo.translate(0, 0, -0.46);
        const bMat = new this.T.MeshBasicMaterial({ color: 0x00aaff, wireframe: true });
        const lMat = new this.T.MeshBasicMaterial({ color: 0x00ffff, wireframe: true });

        this.proxyCamera = new this.T.Group();
        this.proxyCamera.add(new this.T.Mesh(bGeo, bMat));
        this.proxyCamera.add(new this.T.Mesh(lGeo, lMat));
        this.proxyCamera.visible = false;
        this._proxyCamGeos = [bGeo, lGeo];
        this._proxyCamMats = [bMat, lMat];
        this.scene.add(this.proxyCamera);
    }

    _initTargetGizmo() {
        const sGeo = new this.T.SphereGeometry(0.12, 12, 12);
        const sMat = new this.T.MeshBasicMaterial({ color: 0xff8800, wireframe: true });
        const rGeo = new this.T.TorusGeometry(0.22, 0.02, 8, 24);
        const rMat = new this.T.MeshBasicMaterial({ color: 0xff8800 });

        this.targetGizmo = new this.T.Group();
        this.targetGizmo.add(new this.T.Mesh(sGeo, sMat));
        this.targetGizmo.add(new this.T.Mesh(rGeo, rMat));
        this.targetGizmo.visible = false;
        this._targetGizmoGeos = [sGeo, rGeo];
        this._targetGizmoMats = [sMat, rMat];
        this.scene.add(this.targetGizmo);
    }

    _initGrid() {
        this.grid = new this.T.GridHelper(
            this.opt.gridSize, this.opt.gridDivisions, 0x1e1e1e, 0x181818
        );
        this.grid.visible = false;
        this.scene.add(this.grid);
    }


    /* =========================================================================
       UI — BUILD
    ========================================================================= */

    _buildUI() {
        this._ui = {};

        // Root overlay — pointer-events:none; children opt-in via pointer-events:auto
        this._root = this._div(`
      position:fixed;inset:0;z-index:9000;
      pointer-events:none;
      font-family:'JetBrains Mono','Fira Code',monospace;
      font-size:11px;color:#aaa;
    `);
        document.body.appendChild(this._root);

        this._buildTopBar();
        this._buildKfPanel();
        this._buildChapterPanel();
        this._buildMaterialPanel();
        this._buildDirtyBadge();
        this._buildToast();

        // File input outside root (avoids pointer-events conflict).
        // FIX #7: The inline 'change' handler that previously lived here has been
        // removed. It duplicated the handler in _bindUIEvents() and the two
        // conflicted — both fired on every import, always triggering a page reload
        // even when a live loadData path was available. The single unified handler
        // in _bindUIEvents() now owns all import logic.
        this._importInput = document.createElement('input');
        this._importInput.type = 'file';
        this._importInput.accept = '.json';
        this._importInput.style.display = 'none';
        document.body.appendChild(this._importInput);
    }

    _buildTopBar() {
        const bar = this._div(`
      position:absolute;top:16px;right:16px;
      display:flex;flex-direction:column;gap:7px;pointer-events:auto;
    `);

        this._ui.toggleBtn = this._btn('[ EDITOR OFF ]', '#111', '#555', () => this.toggleMode());
        this._ui.toggleBtn.style.fontWeight = 'bold';
        bar.appendChild(this._ui.toggleBtn);

        this._ui.controls = this._div(`display:none;flex-direction:column;gap:5px;`);

        this._ui.exportBtn = this._btn('EXPORT JSON', '#001a33', '#0055ff', () => this.exportJSON());
        this._ui.exportCodePenBtn = this._btn('EXPORT CODEPEN HTML', '#1a0033', '#7700ff', () => this.exportCodePenHTML());
        this._ui.importBtn = this._btn('IMPORT JSON', '#111', '#333', () => this._importInput.click());
        this._ui.screenshotBtn = this._btn('SCREENSHOT  [F]', '#111', '#333', () => this.screenshot());
        this._ui.undoBtn = this._btn('UNDO  [Ctrl+Z]', '#111', '#333', () => this.undo());
        this._ui.redoBtn = this._btn('REDO  [Ctrl+Y]', '#111', '#333', () => this.redo());

        // Scrubber block
        const scrubBox = this._div(`
      background:#0a0a0a;border:1px solid #1e1e1e;border-radius:4px;
      padding:10px;display:flex;flex-direction:column;gap:5px;
    `);
        const scrubLbl = this._div(`color:#333;letter-spacing:.12em;font-size:10px;`);
        scrubLbl.innerText = 'TIMELINE';
        this._ui.scrubber = document.createElement('input');
        this._ui.scrubber.type = 'range';
        this._ui.scrubber.min = '0';
        this._ui.scrubber.max = '1';
        this._ui.scrubber.step = '0.0001';
        this._ui.scrubber.value = '0';
        this._ui.scrubber.style.cssText = 'width:200px;accent-color:#0055ff;cursor:pointer;';
        this._ui.scrubVal = this._div(`color:#333;text-align:right;font-size:10px;`);
        this._ui.scrubVal.innerText = '0.0000';
        scrubBox.appendChild(scrubLbl);
        scrubBox.appendChild(this._ui.scrubber);
        scrubBox.appendChild(this._ui.scrubVal);

        // Grid / target / wheel row
        const row = this._div(`display:flex;gap:5px;`);
        this._ui.gridBtn = this._btn('GRID', '#111', '#333', () => this._toggleGrid());
        this._ui.targetBtn = this._btn('TARGET', '#111', '#333', () => this._toggleTarget());
        this._ui.gridBtn.style.flex = '1';
        this._ui.targetBtn.style.flex = '1';
        row.appendChild(this._ui.gridBtn);
        row.appendChild(this._ui.targetBtn);

        this._ui.wheelBtn = this._btn('WHEEL: SCROLL', '#111', '#333', () => this._toggleWheel());

        const sep = this._div(`height:1px;background:#1a1a1a;margin:2px 0;`);

        [
            this._ui.exportBtn, this._ui.exportCodePenBtn, this._ui.importBtn, this._ui.screenshotBtn,
            sep,
            this._ui.undoBtn, this._ui.redoBtn,
            scrubBox, row, this._ui.wheelBtn,
        ].forEach(el => this._ui.controls.appendChild(el));

        bar.appendChild(this._ui.controls);
        this._root.appendChild(bar);
    }

    _buildKfPanel() {
        const panel = this._div(`
      position:absolute;bottom:16px;left:16px;
      background:#0a0a0a;border:1px solid #1e1e1e;border-radius:5px;
      padding:13px;display:none;flex-direction:column;gap:9px;
      pointer-events:auto;min-width:230px;max-width:270px;
    `);

        const title = this._div(`color:#444;letter-spacing:.14em;font-size:10px;`);
        title.innerText = 'KEYFRAME';

        const modeRow = this._div(`display:flex;gap:5px;`);
        this._ui.btnMove = this._btn('MOVE [G]', '#001a33', '#0055ff', () => this._setMode('translate'));
        this._ui.btnRotate = this._btn('ROTATE [R]', '#111', '#333', () => this._setMode('rotate'));
        this._ui.btnMove.style.flex = '1';
        this._ui.btnRotate.style.flex = '1';
        modeRow.appendChild(this._ui.btnMove);
        modeRow.appendChild(this._ui.btnRotate);

        this._ui.kfProgress = this._numInput('PROGRESS  (0 – 1)', '0.001', '0', '1');
        this._ui.kfFov = this._numInput('FOV  (degrees)', '0.5', '5', '120');

        const sep = this._div(`height:1px;background:#1a1a1a;`);

        this._ui.btnAdd = this._btn('+ ADD POINT AFTER', '#001122', '#0066cc', () => this._addPoint());
        this._ui.btnHold = this._btn('◫ DUPLICATE & HOLD', '#120a00', '#cc6600', () => this._holdPoint());
        this._ui.btnCopy = this._btn('⧉ COPY KEYFRAME', '#111', '#333', () => this._copyKf());
        this._ui.btnPaste = this._btn('⧉ PASTE KEYFRAME', '#111', '#2a2a2a', () => this._pasteKf());
        this._ui.btnDelete = this._btn('— DELETE POINT', '#1a0000', '#cc0000', () => this._deletePoint());

        [
            title, modeRow,
            this._ui.kfProgress.wrap, this._ui.kfFov.wrap,
            sep,
            this._ui.btnAdd, this._ui.btnHold,
            this._ui.btnCopy, this._ui.btnPaste,
            this._ui.btnDelete,
        ].forEach(el => panel.appendChild(el));

        this._ui.kfPanel = panel;
        this._root.appendChild(panel);
    }

    _buildChapterPanel() {
        const panel = this._div(`
      position:absolute;top:16px;left:16px;
      background:#0a0a0a;border:1px solid #1e1e1e;border-radius:5px;
      padding:13px;display:none;flex-direction:column;gap:6px;
      pointer-events:auto;min-width:210px;max-width:250px;
      max-height:80vh;overflow-y:auto;
    `);

        const title = this._div(`color:#444;letter-spacing:.14em;font-size:10px;margin-bottom:2px;`);
        title.innerText = 'SCENE  [Tab to cycle]';

        this._ui.chapterList = this._div(`display:flex;flex-direction:column;gap:3px;`);
        panel.appendChild(title);
        panel.appendChild(this._ui.chapterList);
        this._ui.chapterPanel = panel;
        this._root.appendChild(panel);
    }

    _buildMaterialPanel() {
        const panel = this._div(`
      position:absolute;top:16px;left:16px;
      background:#0a0a0a;border:1px solid #1e1e1e;border-radius:5px;
      padding:13px;display:none;flex-direction:column;gap:9px;
      pointer-events:auto;width:250px;
    `);

        const hdr = this._div(`display:flex;justify-content:space-between;align-items:center;`);
        const ttl = this._div(`color:#444;letter-spacing:.14em;font-size:10px;`);
        ttl.innerText = 'MATERIAL';
        const x = document.createElement('button');
        x.innerText = '×';
        x.style.cssText = `background:none;border:none;color:#444;cursor:pointer;font-size:16px;padding:0;line-height:1;pointer-events:auto;`;
        x.onclick = () => { panel.style.display = 'none'; this.activeMesh = null; };
        hdr.appendChild(ttl);
        hdr.appendChild(x);

        this._ui.meshName = this._div(`color:#0f0;font-size:10px;word-break:break-all;`);

        this._ui.mapSelect = this._select('TEXTURE', [
            ['', '— None —'],
            ['blurry_silver_mirrorball.ktx2', 'blurry_silver_mirrorball'],
            ['chrome-ring.ktx2', 'chrome-ring'],
            ['hex-ao.ktx2', 'hex-ao'],
            ['hex-normal.ktx2', 'hex-normal'],
            ['normalMapSphere.ktx2', 'normalMapSphere'],
            ['studio-env.ktx2', 'studio-env'],
        ]);
        this._ui.mapTypeSelect = this._select('MAP TARGET', [
            ['map', 'Diffuse (map)'],
            ['envMap', 'Environment (envMap)'],
            ['normalMap', 'Normal Map'],
            ['aoMap', 'AO Map'],
            ['roughnessMap', 'Roughness Map'],
            ['metalnessMap', 'Metalness Map'],
        ]);
        this._ui.applyTexBtn = this._btn('APPLY TEXTURE', '#001a33', '#0055ff', () => this._applyTexture());

        [hdr, this._ui.meshName, this._ui.mapSelect.wrap, this._ui.mapTypeSelect.wrap, this._ui.applyTexBtn]
            .forEach(el => panel.appendChild(el));

        this._ui.meshPanel = panel;
        this._root.appendChild(panel);
    }

    _buildDirtyBadge() {
        this._ui.dirtyBadge = this._div(`
      position:absolute;top:16px;left:50%;transform:translateX(-50%);
      background:#bb2200;color:white;padding:4px 12px;border-radius:2px;
      font-size:10px;letter-spacing:.18em;display:none;pointer-events:none;
    `);
        this._ui.dirtyBadge.innerText = '● UNSAVED';
        this._root.appendChild(this._ui.dirtyBadge);
    }

    _buildToast() {
        this._toastEl = this._div(`
      position:fixed;bottom:18px;right:18px;z-index:99999;
      background:#0d0d0d;border:1px solid #222;color:#666;
      padding:7px 13px;border-radius:3px;font-size:10px;
      letter-spacing:.1em;pointer-events:none;
      opacity:0;transition:opacity .25s;
    `);
        document.body.appendChild(this._toastEl);
    }


    /* =========================================================================
       UI — EVENTS
    ========================================================================= */

    _bindUIEvents() {
        this._on(this._ui.scrubber, 'input', (e) => {
            const v = parseFloat(e.target.value);
            this._ui.scrubVal.innerText = v.toFixed(4);
            const max = document.documentElement.scrollHeight - window.innerHeight;
            window.scrollTo(0, v * max);
            this.pipeline.scroll.target = v;
            this.pipeline.scroll.offset = v;
            this.pipeline.update(v);
            this._syncProxyCamera();
        });

        this._on(this._ui.kfProgress.input, 'change', (e) => {
            if (!this.activeKf || !this.activeChapter) return;
            this._pushUndoNow();
            let v = parseFloat(e.target.value);
            const sorted = [...this.activeChapter.cameraPath].sort((a, b) => a.progress - b.progress);
            const idx = sorted.findIndex(k => k === this.activeKf);
            const lo = idx > 0 ? sorted[idx - 1].progress + 0.001 : 0.001;
            const hi = idx < sorted.length - 1 ? sorted[idx + 1].progress - 0.001 : 0.999;
            v = Math.max(lo, Math.min(hi, v));
            this.activeKf.progress = v;
            this._ui.kfProgress.input.value = v;
            this._rebuildChapter(this.activeChapter);
            this._markDirty();
        });

        this._on(this._ui.kfFov.input, 'change', (e) => {
            if (!this.activeKf) return;
            this._pushUndoNow();
            this.activeKf.fov = parseFloat(e.target.value) || 40;
            this._markDirty();
        });

        // FIX #7 (unified handler) + FIX #9 (chapters ref sync):
        // This is now the ONLY 'change' listener on _importInput — the conflicting
        // inline handler in _buildUI() was removed. Two import strategies:
        //   • pipeline.loadData available  → live hot-swap, no reload
        //   • no loadData                  → sessionStorage + reload (clean re-init)
        this._on(this._importInput, 'change', (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                try {
                    const data = JSON.parse(ev.target.result);
                    if (!data || !Array.isArray(data.chapters)) {
                        this._toast('ERROR: Invalid scene.json — missing chapters array.');
                        return;
                    }
                    if (typeof this.pipeline.loadData === 'function') {
                        // Live import path — no page reload needed.
                        this._pushUndoNow();
                        Object.assign(this.pipeline.data, data);
                        // FIX #9: pipeline.chapters is a cached reference set in the
                        // constructor. Object.assign replaces data.chapters but
                        // pipeline.chapters still points at the old array unless
                        // explicitly synced here.
                        this.pipeline.chapters = this.pipeline.data.chapters;
                        this.pipeline.loadData(data);
                        this._refreshChapterList();
                        this.updateVisuals();
                        this._markDirty();
                        this._toast('Imported.');
                    } else {
                        // Fallback: stash + reload for a clean pipeline re-init.
                        sessionStorage.setItem('__scrollstudio_import__', ev.target.result);
                        this._toast('Imported! Reloading scene…');
                        setTimeout(() => location.reload(), 600);
                    }
                } catch (err) {
                    this._toast('Import failed: ' + err.message);
                    console.error(err);
                }
            };
            reader.readAsText(file);
            this._importInput.value = '';
        });
    }

    _bindKeyboard() {
        const h = (e) => {
            if (!this.isActive) return;
            if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
            const ctrl = e.metaKey || e.ctrlKey;
            if (ctrl && e.key === 'z') { e.preventDefault(); this.undo(); return; }
            if (ctrl && (e.key === 'y' || e.key === 'Z')) { e.preventDefault(); this.redo(); return; }
            switch (e.key) {
                case 'g': case 'G': this._setMode('translate'); break;
                case 'r': case 'R': this._setMode('rotate'); break;
                case 'Delete':
                case 'Backspace': this._deletePoint(); break;
                case 'f': case 'F': this.screenshot(); break;
                case 'Tab': e.preventDefault(); this._cycleChapter(); break;
                case 'Escape':
                    if (this.transformControls) this.transformControls.detach();
                    this._hideKfPanel();
                    break;
            }
        };
        this._on(window, 'keydown', h);
    }

    _bindPointer() {
        this._onPointerDown = (e) => {
            if (!this.isActive) return;
            if (e.target.closest('[data-sse]') ||
                e.target.tagName === 'INPUT' ||
                e.target.tagName === 'SELECT' ||
                e.target.tagName === 'BUTTON') return;
            if (this.transformControls && this.transformControls.axis !== null) return;

            this.mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
            this.mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
            this.raycaster.setFromCamera(this.mouse, this.camera);

            // 1. Keyframe gizmos
            const kfHits = this.raycaster.intersectObjects(this.editorSpheres, true);
            if (kfHits.length > 0) {
                let obj = kfHits[0].object;
                while (obj.parent && !obj.userData.kf) obj = obj.parent;
                if (obj.userData.kf) {
                    if (this.transformControls) this.transformControls.attach(obj);
                    obj.userData.isHandle ? this._hideKfPanel() : this._showKfPanel(obj.userData.kf, obj.userData.chapter);
                    return;
                }
            }

            // 2. Deselect
            if (this.transformControls) this.transformControls.detach();
            this._hideKfPanel();

            // 3. Mesh → material editor
            if (this.pipeline.activeChapterId && this.pipeline.chapterInstances) {
                const model = this.pipeline.chapterInstances.get(this.pipeline.activeChapterId);
                if (model) {
                    const mHits = this.raycaster.intersectObject(model, true);
                    if (mHits.length > 0 && mHits[0].object.isMesh) {
                        this._showMeshPanel(mHits[0].object);
                        return;
                    }
                }
            }

            this._ui.meshPanel.style.display = 'none';
            this.activeMesh = null;
        };
        this._on(window, 'pointerdown', this._onPointerDown);
    }

    _on(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        this._listeners.push({ target, type, fn, opts });
    }


    /* =========================================================================
       TOGGLE MODE
    ========================================================================= */

    toggleMode() {
        this.isActive = !this.isActive;
        const on = this.isActive;

        this._ui.toggleBtn.innerText = on ? '[ EDITOR ON ]' : '[ EDITOR OFF ]';
        this._ui.toggleBtn.style.color = on ? '#0055ff' : '#aaa';
        this._ui.toggleBtn.style.borderColor = on ? '#0055ff' : '#555';
        this._ui.controls.style.display = on ? 'flex' : 'none';
        this._ui.chapterPanel.style.display = on ? 'flex' : 'none';

        this.editorGroup.visible = on;
        this.proxyCamera.visible = on;
        this.targetGizmo.visible = false;
        this.grid.visible = on && this._gridOn;

        if (this.orbitControls) this.orbitControls.enabled = on;
        if (this.transformControls) {
            this.transformControls.enabled = on;
            if (!on) this.transformControls.detach();
        }

        if (on) {
            const p = this.pipeline.scroll.target || 0;
            this._ui.scrubber.value = p;
            this._ui.scrubVal.innerText = p.toFixed(4);
            this._refreshChapterList();
            this.updateVisuals();
            this._syncProxyCamera();
        } else {
            this._hideKfPanel();
            this._ui.meshPanel.style.display = 'none';
            this.pipeline.update(this.pipeline.scroll.offset);
        }
    }


    /* =========================================================================
       PROXY CAMERA + TARGET GIZMO
    ========================================================================= */

    _syncProxyCamera() {
        if (!this.proxyCamera || !this.isActive) return;
        this.proxyCamera.position.copy(this.camera.position);
        this.proxyCamera.quaternion.copy(this.camera.quaternion);
        if (this.activeKf?.target && this.targetGizmo) {
            this.targetGizmo.position.set(...this.activeKf.target);
        }
    }

    // Called by the pipeline render / scroll loop
    onScrollUpdate(progress) {
        if (!this.isActive) return;
        this._ui.scrubber.value = progress;
        this._ui.scrubVal.innerText = progress.toFixed(4);
        this._syncProxyCamera();
    }


    /* =========================================================================
       TRANSFORM CONTROLS
    ========================================================================= */

    _setMode(mode) {
        if (this.transformControls) this.transformControls.setMode(mode);
        this._ui.btnMove.style.borderColor = mode === 'translate' ? '#0055ff' : '#333';
        this._ui.btnMove.style.color = mode === 'translate' ? '#0055ff' : '#aaa';
        this._ui.btnRotate.style.borderColor = mode === 'rotate' ? '#0055ff' : '#333';
        this._ui.btnRotate.style.color = mode === 'rotate' ? '#0055ff' : '#aaa';
    }

    _onTransformChange() {
        if (!this.transformControls?.object) return;
        const obj = this.transformControls.object;
        const kf = obj.userData.kf;
        if (!kf) return;

        if (obj.userData.isHandle) {
            if (obj.userData.type === 'in') kf.handleIn = obj.position.toArray();
            if (obj.userData.type === 'out') kf.handleOut = obj.position.toArray();
            obj.userData.linkedLine?.geometry.setFromPoints([obj.userData.kfGroup.position, obj.position]);
        } else {
            const delta = obj.position.clone().sub(new this.T.Vector3(...kf.position));
            kf.position = obj.position.toArray();
            kf.quaternion = obj.quaternion.toArray();

            const { hIn, hOut } = obj.userData;
            if (hIn) {
                hIn.position.add(delta);
                kf.handleIn = hIn.position.toArray();
                hIn.userData.linkedLine?.geometry.setFromPoints([obj.position, hIn.position]);
            }
            if (hOut) {
                hOut.position.add(delta);
                kf.handleOut = hOut.position.toArray();
                hOut.userData.linkedLine?.geometry.setFromPoints([obj.position, hOut.position]);
            }
        }

        this._updateSplineGeo(obj.userData.chapter);
        this._syncProxyCamera();
    }

    _updateSplineGeo(chapter) {
        if (!chapter) return;
        const curves = this.pipeline.curves?.get(chapter.id);
        if (!curves?.segments) return;
        for (let i = 0; i < curves.segments.length; i++) {
            const a = curves.sorted[i], b = curves.sorted[i + 1];
            curves.segments[i].v0.set(...a.position);
            curves.segments[i].v1.set(...(a.handleOut || a.position));
            curves.segments[i].v2.set(...(b.handleIn || b.position));
            curves.segments[i].v3.set(...b.position);
        }
        const line = this.pathLines.get(chapter.id);
        if (line) line.geometry.setFromPoints(curves.posCurve.getPoints(120));
    }


    /* =========================================================================
       CHAPTER / KEYFRAME PANELS
    ========================================================================= */

    _refreshChapterList() {
        const list = this._ui.chapterList;
        list.innerHTML = '';
        if (!this.pipeline.chapters) return;

        this.pipeline.chapters.forEach(chapter => {
            const isAct = chapter.id === this.pipeline.activeChapterId;
            const sec = this._div(`display:flex;flex-direction:column;gap:2px;margin-bottom:6px;`);

            const hdr = this._div(`
        color:${isAct ? '#0055ff' : '#444'};font-size:10px;
        letter-spacing:.1em;padding:5px 3px;cursor:pointer;
        border-bottom:1px solid #181818;pointer-events:auto;
      `);
            hdr.innerText = `▸ ${chapter.id || chapter.name || 'scene'}`;
            hdr.setAttribute('data-sse', '1');
            hdr.onclick = () => this._switchChapter(chapter.id);
            sec.appendChild(hdr);

            const sorted = [...(chapter.cameraPath || [])].sort((a, b) => a.progress - b.progress);
            sorted.forEach((kf, i) => {
                const sel = kf === this.activeKf;
                const row = this._div(`
          display:flex;align-items:center;gap:6px;
          padding:4px 6px;cursor:pointer;border-radius:3px;
          background:${sel ? '#0a1520' : 'transparent'};pointer-events:auto;
        `);
                row.setAttribute('data-sse', '1');

                const dot = this._div(`
          width:5px;height:5px;border-radius:50%;flex-shrink:0;
          background:${sel ? '#0055ff' : '#2a2a2a'};
        `);
                const lbl = this._div(`flex:1;color:${sel ? '#ccc' : '#444'};`);
                lbl.innerText = `KF${i}  ${kf.progress.toFixed(3)}`;

                row.appendChild(dot);
                row.appendChild(lbl);
                row.onclick = () => this._selectKfFromList(kf, chapter);
                sec.appendChild(row);
            });

            list.appendChild(sec);
        });
    }

    _switchChapter(id) {
        if (typeof this.pipeline.setActiveChapter === 'function') {
            this.pipeline.setActiveChapter(id);
        } else {
            this.pipeline.activeChapterId = id;
        }
        this._refreshChapterList();
        this.updateVisuals();
    }

    _cycleChapter() {
        if (!this.pipeline.chapters?.length) return;
        const ids = this.pipeline.chapters.map(c => c.id);
        const curr = ids.indexOf(this.pipeline.activeChapterId);
        this._switchChapter(ids[(curr + 1) % ids.length]);
    }

    _selectKfFromList(kf, chapter) {
        const obj = this.editorSpheres.find(s => s.userData.kf === kf && !s.userData.isHandle);
        if (obj && this.transformControls) this.transformControls.attach(obj);
        this._showKfPanel(kf, chapter);
    }

    _showKfPanel(kf, chapter) {
        this.activeKf = kf;
        this.activeChapter = chapter;
        this._ui.kfPanel.style.display = 'flex';
        this._ui.kfProgress.input.value = kf.progress;
        this._ui.kfFov.input.value = kf.fov || 40;
        if (kf.target && this.targetGizmo) {
            this.targetGizmo.position.set(...kf.target);
            this.targetGizmo.visible = this._showTarget;
        }
        this._refreshChapterList();
    }

    _hideKfPanel() {
        this.activeKf = null;
        this._ui.kfPanel.style.display = 'none';
        if (this.targetGizmo) this.targetGizmo.visible = false;
        this._refreshChapterList();
    }

    _showMeshPanel(mesh) {
        this.activeMesh = mesh;
        // Position below chapter panel to avoid overlap
        const cp = this._ui.chapterPanel;
        this._ui.meshPanel.style.top = (cp.offsetTop + cp.offsetHeight + 10) + 'px';
        this._ui.meshPanel.style.left = '16px';
        this._ui.meshPanel.style.display = 'flex';
        this._ui.meshName.innerText = mesh.name || '(unnamed)';
    }


    /* =========================================================================
       KEYFRAME OPERATIONS
    ========================================================================= */

    _addPoint() {
        if (!this.activeKf || !this.activeChapter) return;
        this._pushUndoNow();
        const sorted = [...this.activeChapter.cameraPath].sort((a, b) => a.progress - b.progress);
        const idx = sorted.indexOf(this.activeKf);
        const nextP = idx < sorted.length - 1
            ? (this.activeKf.progress + sorted[idx + 1].progress) / 2
            : Math.min(1, this.activeKf.progress + 0.05);
        const nkf = this._cloneKf(this.activeKf, nextP);
        nkf.position[0] += 0.5;
        this.activeChapter.cameraPath.push(nkf);
        this._rebuildChapter(this.activeChapter);
        this._markDirty();
    }

    _holdPoint() {
        if (!this.activeKf || !this.activeChapter) return;
        this._pushUndoNow();
        const sorted = [...this.activeChapter.cameraPath].sort((a, b) => a.progress - b.progress);
        const idx = sorted.indexOf(this.activeKf);
        const nextP = idx < sorted.length - 1
            ? (this.activeKf.progress + sorted[idx + 1].progress) / 2
            : Math.min(1, this.activeKf.progress + 0.05);
        const nkf = this._cloneKf(this.activeKf, nextP);
        nkf.handleIn = [...this.activeKf.position];
        nkf.handleOut = [...this.activeKf.position];
        this.activeKf.handleOut = [...this.activeKf.position];
        this.activeChapter.cameraPath.push(nkf);
        this._rebuildChapter(this.activeChapter);
        this._markDirty();
    }

    _deletePoint() {
        if (!this.activeKf || !this.activeChapter) return;
        if (this.activeChapter.cameraPath.length <= 2) {
            this._toast('Minimum 2 keyframes — cannot delete.');
            return;
        }
        this._pushUndoNow();
        const idx = this.activeChapter.cameraPath.indexOf(this.activeKf);
        if (idx !== -1) this.activeChapter.cameraPath.splice(idx, 1);
        if (this.transformControls) this.transformControls.detach();
        this._hideKfPanel();
        this._rebuildChapter(this.activeChapter);
        this._markDirty();
    }

    _copyKf() {
        if (!this.activeKf) return;
        this._clipboard = JSON.parse(JSON.stringify(this.activeKf));
        this._toast('Keyframe copied.');
    }

    _pasteKf() {
        if (!this._clipboard || !this.activeChapter) { this._toast('Nothing to paste.'); return; }
        this._pushUndoNow();
        const nkf = JSON.parse(JSON.stringify(this._clipboard));
        nkf.id = this._uid();
        nkf.progress = Math.min(1, nkf.progress + 0.05);
        this.activeChapter.cameraPath.push(nkf);
        this._rebuildChapter(this.activeChapter);
        this._markDirty();
        this._toast('Keyframe pasted.');
    }

    _cloneKf(src, progress) {
        return {
            id: this._uid(),
            progress,
            position: [...src.position],
            target: [...(src.target || [0, 0, 0])],
            quaternion: [...src.quaternion],
            fov: src.fov || 40,
            focusDistance: src.focusDistance || 5,
            aperture: src.aperture || 0,
            bokehScale: src.bokehScale || 0,
        };
    }

    _rebuildChapter(chapter) {
        if (typeof this.pipeline.updateChapterCurves === 'function') {
            this.pipeline.updateChapterCurves(chapter);
        }
        this.updateVisuals();
        this.pipeline.update(this.pipeline.scroll.target || 0);
        this._refreshChapterList();
    }


    /* =========================================================================
       VISUALS — efficient disposal
    ========================================================================= */

    updateVisuals() {
        // Dispose only the per-call line buffer geometries
        this._editorLineBufs.forEach(g => g.dispose());
        this._editorLineBufs = [];

        while (this.editorGroup.children.length) {
            this.editorGroup.remove(this.editorGroup.children[0]);
        }
        this.editorSpheres = [];
        this.pathLines.clear();

        if (!this.pipeline.chapters) return;

        const isAct = (ch) => ch.id === this.pipeline.activeChapterId;

        this.pipeline.chapters.forEach(chapter => {
            const curves = this.pipeline.curves?.get(chapter.id);
            if (!curves?.sorted) return;
            const active = isAct(chapter);

            // Path spline
            if (curves.posCurve) {
                const pts = curves.posCurve.getPoints(120);
                const geo = new this.T.BufferGeometry().setFromPoints(pts);
                this._editorLineBufs.push(geo);
                const line = new this.T.Line(geo, active ? this.pathMatAct : this.pathMatDim);
                this.editorGroup.add(line);
                this.pathLines.set(chapter.id, line);
            }

            const bMat = active ? this.matBody : this.matBodyDim;
            const lMat = active ? this.matLens : this.matLensDim;

            curves.sorted.forEach(kf => {
                // Camera gizmo
                const grp = new this.T.Group();
                grp.position.set(...kf.position);
                grp.quaternion.set(...kf.quaternion);
                grp.userData = { chapter, kf };

                grp.add(new this.T.Mesh(this.boxGeo, bMat));
                grp.add(new this.T.Mesh(this.coneGeo, lMat));
                this.editorGroup.add(grp);
                this.editorSpheres.push(grp);

                // Bezier handles
                if (kf.handleIn && kf.handleOut) {
                    const hIn = new this.T.Mesh(this.handleGeo, this.handleMat);
                    const hOut = new this.T.Mesh(this.handleGeo, this.handleMat);
                    hIn.position.set(...kf.handleIn);
                    hOut.position.set(...kf.handleOut);
                    hIn.userData = { isHandle: true, type: 'in', kf, chapter, kfGroup: grp };
                    hOut.userData = { isHandle: true, type: 'out', kf, chapter, kfGroup: grp };

                    const gIn = new this.T.BufferGeometry().setFromPoints([grp.position, hIn.position]);
                    const gOut = new this.T.BufferGeometry().setFromPoints([grp.position, hOut.position]);
                    this._editorLineBufs.push(gIn, gOut);

                    const lIn = new this.T.Line(gIn, this.linkMat);
                    const lOut = new this.T.Line(gOut, this.linkMat);

                    hIn.userData.linkedLine = lIn;
                    hOut.userData.linkedLine = lOut;
                    grp.userData.hIn = hIn;
                    grp.userData.hOut = hOut;

                    this.editorGroup.add(hIn, hOut, lIn, lOut);
                    this.editorSpheres.push(hIn, hOut);
                }
            });
        });
    }


    /* =========================================================================
       MATERIAL EDITOR
    ========================================================================= */

    _applyTexture() {
        if (!this.activeMesh) return;
        const texName = this._ui.mapSelect.el.value;
        const target = this._ui.mapTypeSelect.el.value;
        if (!texName) return;

        if (!this._ktx2) {
            this._ktx2 = new this.T.KTX2Loader();
            this._ktx2.setTranscoderPath(this.opt.ktx2TranscoderPath);
            this._ktx2.detectSupport(this.renderer);
        }

        this._ktx2.load(texName, (tex) => {
            tex.encoding = (target === 'map' || target === 'envMap')
                ? this.T.sRGBEncoding : this.T.LinearEncoding;
            if (target === 'envMap') tex.mapping = this.T.EquirectangularReflectionMapping;

            const apply = (mat) => {
                if (mat[target]?.dispose) mat[target].dispose();
                mat[target] = tex;
                mat.needsUpdate = true;
            };
            const m = this.activeMesh.material;
            Array.isArray(m) ? m.forEach(apply) : apply(m);

            const ch = this.pipeline.chapters?.find(c => c.id === this.pipeline.activeChapterId);
            if (ch) {
                ch.materialOverrides ??= {};
                ch.materialOverrides[this.activeMesh.name] ??= {};
                ch.materialOverrides[this.activeMesh.name][target] = texName;
            }
            this._markDirty();
            this._toast('Texture applied.');
        }, undefined, (err) => {
            this._toast('KTX2 load failed: ' + err.message);
        });
    }


    /* =========================================================================
       TOGGLES
    ========================================================================= */

    _toggleGrid() {
        this._gridOn = !this._gridOn;
        this.grid.visible = this._gridOn && this.isActive;
        this._btnActive(this._ui.gridBtn, this._gridOn, '#00aa44');
    }

    _toggleTarget() {
        this._showTarget = !this._showTarget;
        if (this.targetGizmo) {
            this.targetGizmo.visible = this._showTarget && this.isActive && !!this.activeKf;
        }
        this._btnActive(this._ui.targetBtn, this._showTarget, '#aa00ff');
    }

    _toggleWheel() {
        if (!this.orbitControls) return;
        this.orbitControls.enableZoom = !this.orbitControls.enableZoom;
        const on = this.orbitControls.enableZoom;
        this._ui.wheelBtn.innerText = on ? 'WHEEL: ZOOM' : 'WHEEL: SCROLL';
        this._btnActive(this._ui.wheelBtn, on, '#00aa44');
    }

    _btnActive(btn, on, color) {
        btn.style.borderColor = on ? color : '#333';
        btn.style.color = on ? color : '#aaa';
    }


    /* =========================================================================
       UNDO / REDO
    ========================================================================= */

    _snapshot() { return JSON.parse(JSON.stringify(this.pipeline.data)); }

    _pushUndoNow() { this._pushUndo(this._snapshot()); }

    _pushUndo(snap) {
        this._undoStack.push(snap);
        if (this._undoStack.length > this._MAX_UNDO) this._undoStack.shift();
        this._redoStack = [];
    }

    undo() {
        if (!this._undoStack.length) { this._toast('Nothing to undo.'); return; }
        this._redoStack.push(this._snapshot());
        this._applySnapshot(this._undoStack.pop());
        this._toast('Undo.');
    }

    redo() {
        if (!this._redoStack.length) { this._toast('Nothing to redo.'); return; }
        this._undoStack.push(this._snapshot());
        this._applySnapshot(this._redoStack.pop());
        this._toast('Redo.');
    }

    _applySnapshot(data) {
        Object.assign(this.pipeline.data, data);
        // FIX #8: pipeline.chapters is a cached reference set in the pipeline
        // constructor. Object.assign replaces data.chapters but pipeline.chapters
        // still points at the pre-snapshot array. Sync it explicitly so that
        // update(), updateChapterCurves(), and any other pipeline readers see
        // the correct chapter objects after every undo/redo.
        this.pipeline.chapters = this.pipeline.data.chapters;
        if (typeof this.pipeline.loadData === 'function') this.pipeline.loadData(data);
        this._refreshChapterList();
        this.updateVisuals();
        this.pipeline.update(this.pipeline.scroll.target || 0);
        this._markDirty();
    }


    /* =========================================================================
       DIRTY STATE
    ========================================================================= */

    _markDirty() { this.isDirty = true; this._ui.dirtyBadge.style.display = 'block'; }
    _clearDirty() { this.isDirty = false; this._ui.dirtyBadge.style.display = 'none'; }


    /* =========================================================================
       EXPORT / SCREENSHOT
    ========================================================================= */

    exportJSON() {
        const blob = new Blob([JSON.stringify(this.pipeline.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        Object.assign(document.createElement('a'), { href: url, download: 'scene.json' }).click();
        URL.revokeObjectURL(url);
        this._clearDirty();
        this._toast('Exported scene.json');
    }

    async exportCodePenHTML() {
        this._toast('Exporting CodePen files…');

        let pipelineSource = '';
        try {
            const r = await fetch('ScrollyPipeline.js');
            pipelineSource = await r.text();
        } catch (e) {
            this._toast('ERROR: Could not read ScrollyPipeline.js');
            console.error(e);
            return;
        }

        const cdnScripts = [
            'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/DRACOLoader.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/environments/RoomEnvironment.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/EffectComposer.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/RenderPass.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/ShaderPass.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/CopyShader.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/LuminosityHighPassShader.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/UnrealBloomPass.js',
            'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/KTX2Loader.js',
        ];

        // ── codepen.html — paste into CodePen's HTML pane ────────────────────
        const cpHTML = [
            '<!-- In CodePen Settings > JS, add these as External Scripts: -->',
            cdnScripts.map(u => '<!-- ' + u + ' -->').join('\n'),
            '',
            '<div id="app"></div>',
        ].join('\n');

        // ── codepen.css — paste into CodePen's CSS pane ───────────────────────
        const cpCSS = [
            '* { box-sizing: border-box; }',
            '',
            'body {',
            '  margin: 0;',
            '  background: #000;',
            '  overflow-x: hidden;',
            "  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;",
            '  color: white;',
            '}',
            '',
            '#app {',
            '  position: fixed;',
            '  top: 0; left: 0;',
            '  width: 100%;',
            '  height: 100vh;',
            '}',
        ].join('\n');

        // ── codepen.js — paste into CodePen's JS pane ────────────────────────
        const sceneJSON = JSON.stringify(this.pipeline.data);
        const cpJS = [
            '// ── ScrollyPipeline engine ───────────────────────────────────────────────',
            pipelineSource,
            '',
            '// ── Baked scene data ─────────────────────────────────────────────────────',
            'var __SCENE_DATA__ = ' + sceneJSON + ';',
            '',
            '// ── Bootstrap ────────────────────────────────────────────────────────────',
            '(function () {',
            '  function init() {',
            '    try {',
            '      window.pipeline = new ScrollyPipeline({',
            '        container: document.getElementById("app"),',
            '        data: __SCENE_DATA__',
            '      });',
            '    } catch (e) {',
            '      console.error("ScrollyPipeline init failed:", e);',
            '    }',
            '  }',
            '  if (document.readyState === "loading") {',
            '    document.addEventListener("DOMContentLoaded", init);',
            '  } else {',
            '    init();',
            '  }',
            '})();',
        ].join('\n');

        // ── Trigger downloads ─────────────────────────────────────────────────
        function dl(filename, content, mime) {
            const blob = new Blob([content], { type: mime });
            const url = URL.createObjectURL(blob);
            Object.assign(document.createElement('a'), { href: url, download: filename }).click();
            URL.revokeObjectURL(url);
        }

        dl('codepen.html', cpHTML, 'text/html');
        setTimeout(() => dl('codepen.css',  cpCSS, 'text/css'),        200);
        setTimeout(() => dl('codepen.js',   cpJS,  'text/javascript'),  400);

        this._toast('3 files downloaded — paste each into the matching CodePen pane.');
    }

    screenshot() {
        this.renderer.render(this.scene, this.camera);
        Object.assign(document.createElement('a'), {
            href: this.renderer.domElement.toDataURL('image/png'),
            download: `frame_${(this.pipeline.scroll.target || 0).toFixed(4)}.png`,
        }).click();
        this._toast('Screenshot saved.');
    }


    /* =========================================================================
       TOAST
    ========================================================================= */

    _toast(msg) {
        this._toastEl.innerText = msg;
        this._toastEl.style.opacity = '1';
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => { this._toastEl.style.opacity = '0'; }, 2400);
    }


    /* =========================================================================
       DOM HELPERS
    ========================================================================= */

    _div(css) {
        const el = document.createElement('div');
        el.style.cssText = css;
        el.setAttribute('data-sse', '1');
        return el;
    }

    _btn(label, bg, border, onClick) {
        const b = document.createElement('button');
        b.innerText = label;
        b.setAttribute('data-sse', '1');
        b.style.cssText = `
      background:${bg};color:#aaa;border:1px solid ${border};
      padding:6px 11px;cursor:pointer;border-radius:3px;
      font-family:inherit;font-size:11px;letter-spacing:.1em;
      text-align:left;pointer-events:auto;
      transition:color .12s,border-color .12s;
    `;
        b.onclick = onClick;
        return b;
    }

    _numInput(label, step, min, max) {
        const wrap = this._div(`display:flex;flex-direction:column;gap:3px;`);
        const lbl = this._div(`color:#333;font-size:10px;letter-spacing:.08em;`);
        lbl.innerText = label;
        const input = document.createElement('input');
        input.type = 'number'; input.step = step; input.min = min; input.max = max;
        input.setAttribute('data-sse', '1');
        input.style.cssText = `
      background:#0d0d0d;color:#ccc;border:1px solid #1e1e1e;
      padding:5px;border-radius:3px;width:100%;box-sizing:border-box;
      font-family:inherit;font-size:11px;pointer-events:auto;
    `;
        wrap.appendChild(lbl);
        wrap.appendChild(input);
        return { wrap, input };
    }

    _select(label, options) {
        const wrap = this._div(`display:flex;flex-direction:column;gap:3px;`);
        const lbl = this._div(`color:#333;font-size:10px;letter-spacing:.08em;`);
        lbl.innerText = label;
        const el = document.createElement('select');
        el.setAttribute('data-sse', '1');
        el.style.cssText = `
      width:100%;background:#0d0d0d;color:#ccc;border:1px solid #1e1e1e;
      padding:5px;border-radius:3px;pointer-events:auto;
      font-family:inherit;font-size:11px;
    `;
        options.forEach(([value, text]) => {
            const opt = document.createElement('option');
            opt.value = value; opt.innerText = text;
            el.appendChild(opt);
        });
        wrap.appendChild(lbl);
        wrap.appendChild(el);
        return { wrap, el };
    }

    _uid() { return Math.random().toString(36).substring(2, 11); }


    /* =========================================================================
       DESTROY — complete teardown, zero leaks
    ========================================================================= */

    destroy() {
        // DOM event listeners
        this._listeners.forEach(({ target, type, fn, opts }) => {
            target.removeEventListener(type, fn, opts);
        });
        this._listeners = [];

        // TransformControls
        if (this.transformControls) {
            this.transformControls.removeEventListener('dragging-changed', this._tcOnDrag);
            this.transformControls.removeEventListener('change', this._tcOnChange);
            this.transformControls.detach();
            this.transformControls.dispose();
            this.scene.remove(this.transformControls);
            this.transformControls = null;
        }

        // OrbitControls
        if (this.orbitControls) {
            this.orbitControls.dispose();
            this.orbitControls = null;
        }

        // Editor group
        this._editorLineBufs.forEach(g => g.dispose());
        this._editorLineBufs = [];
        while (this.editorGroup.children.length) {
            this.editorGroup.remove(this.editorGroup.children[0]);
        }
        this.scene.remove(this.editorGroup);

        // Proxy camera
        if (this.proxyCamera) {
            this._proxyCamGeos.forEach(g => g.dispose());
            this._proxyCamMats.forEach(m => m.dispose());
            this.scene.remove(this.proxyCamera);
            this.proxyCamera = null;
        }

        // Target gizmo
        if (this.targetGizmo) {
            this._targetGizmoGeos.forEach(g => g.dispose());
            this._targetGizmoMats.forEach(m => m.dispose());
            this.scene.remove(this.targetGizmo);
            this.targetGizmo = null;
        }

        // Grid
        if (this.grid) {
            this.grid.geometry.dispose();
            this.grid.material.dispose();
            this.scene.remove(this.grid);
            this.grid = null;
        }

        // Shared geometry + materials
        [this.boxGeo, this.coneGeo, this.handleGeo].forEach(g => g?.dispose());
        [
            this.matBody, this.matBodyDim, this.matLens, this.matLensDim,
            this.handleMat, this.linkMat, this.pathMatAct, this.pathMatDim,
        ].forEach(m => m?.dispose());

        // KTX2 loader
        if (this._ktx2) { this._ktx2.dispose?.(); this._ktx2 = null; }

        // DOM nodes
        this._root?.parentNode?.removeChild(this._root);
        this._importInput?.parentNode?.removeChild(this._importInput);
        this._toastEl?.parentNode?.removeChild(this._toastEl);
        clearTimeout(this._toastTimer);

        // Pipeline ref
        if (this.pipeline.editor === this) this.pipeline.editor = null;
        this.isActive = false;
    }
}

window.ScrollStudioEditor = ScrollStudioEditor;