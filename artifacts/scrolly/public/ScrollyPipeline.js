/**
 * ScrollyPipeline.js — modified for Replit build.
 * Changes from original:
 *  - Removed 17 placeholder kinetic blocks; only fromData beats render
 *  - Fixed title overflow: white-space:nowrap, overflow:hidden, max-width constrained
 *  - Fixed kinetic-block container: overflow:hidden
 *  - Fixed desc max-width to respect viewport
 */

class ScrollyPipeline {
    constructor(options) {
        this.container = options.container || document.body;
        this.data = options.data;
        this.chapters = this.data.chapters;
        this.assets = this.data.embeddedAssets || {};

        this.scene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 1000);
        this.renderer = new THREE.WebGLRenderer({
            antialias: true, alpha: true, powerPreference: 'high-performance'
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.container.appendChild(this.renderer.domElement);

        this.clock = new THREE.Clock();
        this.scroll = { offset: 0, target: 0 };
        this.chapterInstances = new Map();
        this.activeChapterId = null;
        this.curves = new Map();
        this._ppClasses = null;

        this.init().catch(e => console.error('[ScrollyPipeline] init() rejected:', e));
    }

    async init() {
        console.log('[SP] init start');
        await this.loadGsap();
        console.log('[SP] gsap done');
        await this.loadPostProcessing();
        console.log('[SP] postprocessing done');

        this.setupPostProcessing();
        this.setupLighting();
        this.setupOverlay();
        this.setupKineticContent();
        console.log('[SP] setup done');

        if (this.data.typography && this.data.typography.fonts) {
            this.data.typography.fonts.forEach(f => this.loadFont(f));
        }

        try {
            await this.loadAllChapters();
            console.log('[SP] chapters loaded, instances:', this.chapterInstances.size);
        } catch (e) {
            console.error('[ScrollyPipeline] loadAllChapters failed:', e);
        }

        this.setupScroll();
        this.onResize();
        window.addEventListener('resize', () => this.onResize());
        this.animate();
        this.update(0);
        console.log('[SP] running');
    }

    loadGsap() {
        return new Promise((resolve) => {
            if (window.gsap && window.ScrollTrigger) { resolve(); return; }

            const loadScript = (src) => new Promise((res, rej) => {
                const s = document.createElement('script');
                s.src = src;
                s.onload = res;
                s.onerror = () => rej(new Error('Failed to load: ' + src));
                document.head.appendChild(s);
            });

            loadScript('https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js')
            .then(() => {
                const plugins = ['https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/ScrollTrigger.min.js'];
                return Promise.allSettled(plugins.map(loadScript));
            })
            .then((results) => {
                results.forEach((r) => {
                    if (r.status === 'rejected') console.warn('[ScrollyPipeline] GSAP plugin failed:', r.reason);
                });
                try {
                    if (window.ScrollTrigger) gsap.registerPlugin(ScrollTrigger);
                } catch (e) {
                    console.warn('[ScrollyPipeline] gsap.registerPlugin error:', e);
                }
                resolve();
            })
            .catch((e) => {
                console.error('[ScrollyPipeline] GSAP core failed:', e);
                resolve();
            });
        });
    }

    loadPostProcessing() {
        return new Promise((resolve) => {
            if (typeof EffectComposer !== 'undefined' || THREE.EffectComposer) {
                resolve(); return;
            }

            const scripts = [
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/EffectComposer.js',
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/RenderPass.js',
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/ShaderPass.js',
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/LuminosityHighPassShader.js',
                'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/UnrealBloomPass.js',
            ];

            scripts.reduce((chain, src) => {
                return chain.then(() => new Promise((res) => {
                    const s = document.createElement('script');
                    s.src = src;
                    s.onload = res;
                    s.onerror = () => { console.warn('[ScrollyPipeline] Post-processing failed (bloom disabled):', src); res(); };
                    document.head.appendChild(s);
                }));
            }, Promise.resolve()).then(resolve);
        });
    }

    setupOverlay() {
        this.overlay = document.createElement('div');
        this.overlay.className = 'scrolly-overlay';
        this.overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:10;overflow:hidden;';
        this.container.appendChild(this.overlay);

        this.transitionOverlay = document.createElement('div');
        this.transitionOverlay.className = 'scrolly-transition-overlay';
        this.transitionOverlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:20;opacity:0;transition:background 0.2s;';
        this.container.appendChild(this.transitionOverlay);

        this.hotspotElements = new Map();
        this.chapters.forEach(chapter => {
            (chapter.spatialAnnotations || []).forEach(h => {
                const el = document.createElement('div');
                el.className = 'hotspot';
                el.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none;transition:opacity 0.4s;width:280px;padding:1.5rem;background:rgba(5,5,5,0.9);backdrop-filter:blur(32px);border-radius:1.5rem;border:1px solid rgba(255,255,255,0.1);color:white;";

                const title = document.createElement('h4');
                title.innerText = h.label;
                title.style.cssText = "margin:0;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:0.2em;";

                const content = document.createElement('p');
                content.innerText = h.content;
                content.style.cssText = "margin:0.5rem 0 0 0;font-size:11px;line-height:1.6;opacity:0.6;font-weight:500;";

                el.appendChild(title);
                el.appendChild(content);
                this.overlay.appendChild(el);
                this.hotspotElements.set(h.id, { el, pos: new THREE.Vector3(...h.position), visibleAt: h.visibleAt });
            });
        });
    }

    // === KINETIC TYPOGRAPHY — only data-driven beats, no placeholder blocks ===
    setupKineticContent() {
        this.kineticContainer = document.createElement('div');
        this.kineticContainer.className = 'kinetic-overlay';
        this.kineticContainer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:15;overflow:hidden;';
        this.container.appendChild(this.kineticContainer);

        // Start with an empty list — no placeholder numbered blocks
        this.kineticBlocks = [];

        const styleOptions = ['explosion', 'glitch', 'liquid', 'neon', 'magnetic'];
        const dataBeats = this.chapters.flatMap(c => c.narrativeBeats || []);
        dataBeats.forEach((beat, idx) => {
            this.kineticBlocks.push({
                progress: beat.progress,
                end: beat.progress + 0.06,
                style: styleOptions[idx % styleOptions.length],
                align: beat.style?.textAlign || 'left',
                title: beat.title,
                desc: beat.description,
                fromData: true,
            });
        });

        this.kineticBlocks.sort((a, b) => a.progress - b.progress);
        this.kineticAnimations = new Map();

        this.kineticBlocks.forEach((block, idx) => {
            const el = document.createElement('div');
            el.className = 'kinetic-block';
            el.style.cssText = `
                position:fixed;
                inset:0;
                display:none;
                flex-direction:column;
                justify-content:center;
                align-items:${block.align === 'center' ? 'center' : block.align === 'right' ? 'flex-end' : 'flex-start'};
                text-align:${block.align || 'left'};
                padding:8vw;
                pointer-events:none;
                will-change:transform,opacity,filter;
                mix-blend-mode:difference;
                overflow:hidden;
                box-sizing:border-box;
            `;

            const title = document.createElement('h2');
            title.innerText = block.title;
            title.style.cssText = `
                font-size:clamp(3rem, 10vw, 8rem);
                margin-bottom:1rem;
                line-height:0.9;
                font-weight:900;
                text-transform:uppercase;
                font-style:italic;
                font-family:'forma-djr-mono',monospace;
                color:#fff;
                will-change:transform,opacity,filter;
                display:block;
                letter-spacing:-0.02em;
                white-space:nowrap;
                overflow:hidden;
                text-overflow:ellipsis;
                max-width:84vw;
            `;

            const desc = document.createElement('p');
            desc.innerText = block.desc;
            desc.style.cssText = `
                font-size:clamp(0.85rem, 1.8vw, 1.2rem);
                line-height:1.5;
                opacity:0.6;
                max-width:min(500px, 84vw);
                font-family:'forma-djr-mono',monospace;
                color:#fff;
                will-change:transform,opacity,filter;
                text-transform:uppercase;
                overflow:hidden;
                word-break:break-word;
                margin:0;
            `;

            el.appendChild(title);
            el.appendChild(desc);
            this.kineticContainer.appendChild(el);

            this.kineticAnimations.set(idx, { el, title, desc, block, active: false, tl: null });
        });
    }

    // === ANIMATION ENGINES ===

    _splitChars(el) {
        const text = el.textContent;
        el.innerHTML = '';
        return text.split('').map((char) => {
            const span = document.createElement('span');
            span.textContent = char === ' ' ? '\u00A0' : char;
            span.style.display = 'inline-block';
            span.style.willChange = 'transform,opacity,filter';
            el.appendChild(span);
            return span;
        });
    }

    _splitWords(el) {
        const text = el.textContent;
        el.innerHTML = '';
        return text.split(' ').map((word, i) => {
            const span = document.createElement('span');
            span.textContent = word;
            span.style.display = 'inline-block';
            span.style.whiteSpace = 'nowrap';
            span.style.willChange = 'transform,opacity,filter';
            if (i > 0) el.appendChild(document.createTextNode(' '));
            el.appendChild(span);
            return span;
        });
    }

    _animateExplosion(anim) {
        const { title, desc } = anim;
        const titleChars = this._splitChars(title);
        const descWords = this._splitWords(desc);
        const tl = gsap.timeline({ paused: true });

        tl.fromTo(titleChars,
            { opacity: 0, y: () => gsap.utils.random(-200, 200), x: () => gsap.utils.random(-400, 400), rotationZ: () => gsap.utils.random(-180, 180), rotationX: () => gsap.utils.random(-90, 90), scale: () => gsap.utils.random(0.1, 3), filter: 'blur(25px)' },
            { opacity: 1, y: 0, x: 0, rotationZ: 0, rotationX: 0, scale: 1, filter: 'blur(0px)', duration: 1.4, stagger: { each: 0.03, from: 'random' }, ease: 'expo.out' }
        );
        tl.fromTo(descWords,
            { opacity: 0, y: 50, filter: 'blur(20px)' },
            { opacity: 0.6, y: 0, filter: 'blur(0px)', duration: 0.9, stagger: 0.06, ease: 'power3.out' },
            '-=0.7'
        );
        tl.to(titleChars,
            { opacity: 0, y: () => gsap.utils.random(-150, 150), x: () => gsap.utils.random(-300, 300), rotationZ: () => gsap.utils.random(-90, 90), scale: 0.2, filter: 'blur(20px)', duration: 1.0, stagger: { each: 0.02, from: 'end' }, ease: 'power2.in' },
            '+=2.0'
        );
        tl.to(descWords, { opacity: 0, y: -40, filter: 'blur(15px)', duration: 0.6, stagger: 0.03, ease: 'power2.in' }, '<');

        return tl;
    }

    _animateGlitch(anim) {
        const { title, desc } = anim;
        const glitchChars = '!<>-_\\\\/[]{}—=+*^?#________';
        const originalTitle = title.textContent;
        const titleChars = this._splitChars(title);
        const descWords = this._splitWords(desc);

        gsap.set(titleChars, { opacity: 0 });
        const tl = gsap.timeline({ paused: true });

        titleChars.forEach((char, i) => {
            tl.to(char, {
                opacity: 1, duration: 0.01,
                onStart: () => {
                    let iterations = 0;
                    const original = originalTitle[i];
                    const interval = setInterval(() => {
                        char.textContent = glitchChars[Math.floor(Math.random() * glitchChars.length)];
                        iterations++;
                        if (iterations > 8 + i * 2) { clearInterval(interval); char.textContent = original === ' ' ? '\u00A0' : original; }
                    }, 20);
                },
            }, i * 0.05);
        });

        tl.fromTo(title, { textShadow: '-5px 0 #ff0000, 5px 0 #00ffff' }, { textShadow: '0px 0 transparent', duration: 0.4, ease: 'power2.out' }, '-=0.3');
        tl.fromTo(descWords, { opacity: 0, y: 30, filter: 'blur(20px)' }, { opacity: 0.6, y: 0, filter: 'blur(0px)', duration: 0.8, stagger: 0.05, ease: 'power3.out' }, '-=0.2');
        tl.to(titleChars, { opacity: 0, duration: 0.05, stagger: 0.02, onStart: () => { titleChars.forEach(c => { c.textContent = glitchChars[Math.floor(Math.random() * glitchChars.length)]; }); } }, '+=2.0');
        tl.to(descWords, { opacity: 0, filter: 'blur(15px)', duration: 0.5, ease: 'power2.in' }, '<');

        return tl;
    }

    _animateLiquid(anim) {
        const { title, desc } = anim;
        const titleChars = this._splitChars(title);
        const descWords = this._splitWords(desc);
        const tl = gsap.timeline({ paused: true });

        tl.fromTo(titleChars,
            { opacity: 0, y: (i) => Math.sin(i * 0.5) * 120, x: (i) => Math.cos(i * 0.3) * 100, scaleY: 4, scaleX: 0.1, filter: 'blur(30px)' },
            { opacity: 1, y: 0, x: 0, scaleY: 1, scaleX: 1, filter: 'blur(0px)', duration: 1.6, stagger: { each: 0.025, from: 'center' }, ease: 'elastic.out(1, 0.5)' }
        );
        tl.fromTo(descWords, { opacity: 0, y: 60, filter: 'blur(25px)' }, { opacity: 0.6, y: 0, filter: 'blur(0px)', duration: 1.0, stagger: 0.05, ease: 'power3.out' }, '-=0.9');
        tl.to(titleChars, { opacity: 0, y: (i) => Math.sin(i * 0.8) * -120, x: (i) => Math.cos(i * 0.5) * 100, scale: 0, filter: 'blur(25px)', duration: 1.0, stagger: { each: 0.015, from: 'random' }, ease: 'power3.in' }, '+=2.0');
        tl.to(descWords, { opacity: 0, filter: 'blur(15px)', duration: 0.5, stagger: 0.02, ease: 'power2.in' }, '<');

        return tl;
    }

    _animateNeon(anim) {
        const { title, desc } = anim;
        const titleChars = this._splitChars(title);
        const colors = ['#ff006e', '#8338ec', '#3a86ff', '#06ffa5', '#ffbe0b', '#fb5607', '#ff006e', '#8338ec'];

        gsap.set(titleChars, { opacity: 0 });
        const tl = gsap.timeline({ paused: true });

        titleChars.forEach((char, i) => {
            const color = colors[i % colors.length];
            tl.to(char, { opacity: 1, color: color, textShadow: `0 0 10px ${color}, 0 0 30px ${color}, 0 0 60px ${color}`, duration: 0.04, ease: 'steps(1)' }, i * 0.04);
            tl.to(char, { opacity: 0.15, duration: 0.03, ease: 'steps(1)' }, i * 0.04 + 0.04);
            tl.to(char, { opacity: 1, color: '#fff', textShadow: 'none', duration: 0.04, ease: 'steps(1)' }, i * 0.04 + 0.07);
        });

        tl.fromTo(desc, { opacity: 0, y: 25, filter: 'blur(15px)' }, { opacity: 0.6, y: 0, filter: 'blur(0px)', duration: 0.7, ease: 'power3.out' }, '-=0.3');
        tl.to(titleChars, { opacity: 0, textShadow: '0 0 8px #ff0000', duration: 0.08, stagger: 0.015, ease: 'steps(2)' }, '+=2.0');
        tl.to(desc, { opacity: 0, filter: 'blur(15px)', duration: 0.4, ease: 'power2.in' }, '<');

        return tl;
    }

    _animateMagnetic(anim) {
        const { title, desc } = anim;
        const titleChars = this._splitChars(title);
        const descWords = this._splitWords(desc);
        const tl = gsap.timeline({ paused: true });

        tl.fromTo(titleChars,
            { opacity: 0, x: (i) => (i % 2 === 0 ? -window.innerWidth * 0.7 : window.innerWidth * 0.7), y: () => gsap.utils.random(-200, 200), rotation: () => gsap.utils.random(-360, 360), scale: 3, filter: 'blur(40px)' },
            { opacity: 1, x: 0, y: 0, rotation: 0, scale: 1, filter: 'blur(0px)', duration: 1.2, stagger: { each: 0.02, from: 'edges' }, ease: 'expo.out' }
        );
        tl.fromTo(descWords, { opacity: 0, y: 50, filter: 'blur(20px)' }, { opacity: 0.6, y: 0, filter: 'blur(0px)', duration: 0.8, stagger: 0.05, ease: 'power3.out' }, '-=0.5');
        tl.to(titleChars, { opacity: 0, x: (i) => (i % 2 === 0 ? -400 : 400), scale: 0.05, filter: 'blur(25px)', duration: 0.9, stagger: { each: 0.015, from: 'center' }, ease: 'power3.in' }, '+=2.0');
        tl.to(descWords, { opacity: 0, filter: 'blur(12px)', duration: 0.4, stagger: 0.02, ease: 'power2.in' }, '<');

        return tl;
    }

    _createTimeline(anim) {
        switch (anim.block.style) {
            case 'explosion': return this._animateExplosion(anim);
            case 'glitch':    return this._animateGlitch(anim);
            case 'liquid':    return this._animateLiquid(anim);
            case 'neon':      return this._animateNeon(anim);
            case 'magnetic':  return this._animateMagnetic(anim);
            default:          return this._animateExplosion(anim);
        }
    }

    loadFont(font) {
        if (font.source === 'cdn' && font.url) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = font.url;
            document.head.appendChild(link);
        } else if (font.source === 'local') {
            const src = font.data ? font.data : font.localPath;
            if (!src) return;
            const style = document.createElement('style');
            style.textContent = `@font-face { font-family: '${font.name}'; src: url('${src}') format('woff2'); font-display: swap; }`;
            document.head.appendChild(style);
        }
    }

    setupPostProcessing() {
        const EffectComposer = THREE.EffectComposer || window.EffectComposer;
        const RenderPass     = THREE.RenderPass     || window.RenderPass;
        const UnrealBloomPass = THREE.UnrealBloomPass || window.UnrealBloomPass;

        if (EffectComposer && RenderPass && UnrealBloomPass) {
            this.composer = new EffectComposer(this.renderer);
            this.composer.addPass(new RenderPass(this.scene, this.camera));
            this.bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.4, 0.3, 0.85);
            this.composer.addPass(this.bloomPass);
        }
    }

    setupLighting() {
        this.ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
        this.scene.add(this.ambientLight);

        this.directionalLight = new THREE.DirectionalLight(0xffffff, 1.2);
        this.directionalLight.position.set(5, 10, 7.5);
        this.scene.add(this.directionalLight);

        if (THREE.RoomEnvironment) {
            const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
            if (typeof pmremGenerator.compileEquirectangularShader === 'function') {
                pmremGenerator.compileEquirectangularShader();
            }
            this.scene.environment = pmremGenerator.fromScene(new THREE.RoomEnvironment(), 0.04).texture;
        }
    }

    _transparentTexture() {
        if (this._cachedTransparentTex) return this._cachedTransparentTex;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, 1, 1);
        this._cachedTransparentTex = new THREE.CanvasTexture(canvas);
        return this._cachedTransparentTex;
    }

    _setTextureSRGB(tex) {
        if (THREE.SRGBColorSpace !== undefined) { tex.colorSpace = THREE.SRGBColorSpace; }
        else if (THREE.sRGBEncoding !== undefined) { tex.encoding = THREE.sRGBEncoding; }
    }

    _setTextureLinear(tex) {
        if (THREE.LinearSRGBColorSpace !== undefined) { tex.colorSpace = THREE.LinearSRGBColorSpace; }
        else if (THREE.LinearEncoding !== undefined) { tex.encoding = THREE.LinearEncoding; }
    }

    async loadAllChapters() {
        const loader = new THREE.GLTFLoader();
        if (THREE.DRACOLoader) {
            const dracoLoader = new THREE.DRACOLoader();
            dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
            loader.setDRACOLoader(dracoLoader);
        }

        this.textureLoader = new THREE.TextureLoader();
        this.textureLoader.crossOrigin = 'anonymous';

        // Animated GIF — TextureLoader creates an img-backed texture.
        // Adding that img to the DOM ensures the browser advances GIF frames.
        // Setting needsUpdate = true every frame re-uploads the current animated frame to GPU.
        this.gifTexture = this.textureLoader.load(
            '/textures/Carbonfire.gif',
            (tex) => {
                // tex.image is the HTMLImageElement the loader created
                if (tex.image instanceof HTMLImageElement) {
                    tex.image.style.cssText = 'position:fixed;top:-9999px;left:-9999px;pointer-events:none;width:1px;height:1px;';
                    document.body.appendChild(tex.image);
                    console.log('[SP] GIF loaded and in DOM, size:', tex.image.naturalWidth, tex.image.naturalHeight);
                }
            },
            undefined,
            (err) => console.warn('[SP] GIF load error:', err)
        );
        this.gifTexture.flipY = true;
        this._setTextureSRGB(this.gifTexture);

        // 18 Glass-Displacement images for the curved cylinder screens (served locally)
        const glassUrls = [
            '/textures/glass/BlueAndBlack.png',
            '/textures/glass/CentralWhiteShineOnBlue.png',
            '/textures/glass/CentralGreenMuted.png',
            '/textures/glass/CentralBlueBreakthrough.png',
            '/textures/glass/CentralBlue.png',
            '/textures/glass/BluesAndPinkSwirl.png',
            '/textures/glass/BlueYellowAndPink.png',
            '/textures/glass/DarkGreenShine.png',
            '/textures/glass/DepressedAndWarmOne.png',
            '/textures/glass/DepressedAndWarmTwo.png',
            '/textures/glass/LightBlue.png',
            '/textures/glass/LookOutTheWindowBlur.png',
            '/textures/glass/MellowPeachFilm.png',
            '/textures/glass/MutedAndSoft.png',
            '/textures/glass/MutedWithRed.png',
            '/textures/glass/NakedAndMuted.png',
            '/textures/glass/NotFullyRipeLemon.png',
            '/textures/glass/OrangeAndPinkNeon.png',
        ];
        this.screenTextures = glassUrls.map(url => {
            const tex = this.textureLoader.load(url);
            tex.flipY = true;
            this._setTextureSRGB(tex);
            return tex;
        });

        let screenCounter = 0;

        for (const chapter of this.chapters) {
            const modelUrl = this.assets[chapter.id] || chapter.modelUrl;

            let gltf;
            try {
                gltf = await new Promise((resolve, reject) => {
                    loader.load(modelUrl, resolve, undefined, reject);
                });
            } catch (e) {
                console.error(`[ScrollyPipeline] Failed to load model for chapter "${chapter.id}":`, e);
                continue;
            }

            const model = gltf.scene;

            if (gltf.animations && gltf.animations.length > 0) {
                if (!this.mixers) this.mixers = [];
                const mixer = new THREE.AnimationMixer(model);
                gltf.animations.forEach(clip => mixer.clipAction(clip).play());
                this.mixers.push(mixer);
            }

            const box = new THREE.Box3().setFromObject(model);
            const size = new THREE.Vector3();
            box.getSize(size);
            const maxDim = Math.max(size.x, size.y, size.z) || 1;
            const normScale = 10 / maxDim;
            model.scale.set(normScale, normScale, normScale);

            const newBox = new THREE.Box3().setFromObject(model);
            const center = new THREE.Vector3();
            newBox.getCenter(center);
            model.position.x = -center.x;
            model.position.z = -center.z;
            model.position.y = -newBox.min.y;

            const config = chapter.environment || {};
            model.scale.multiplyScalar(config.modelScale || 1);
            if (config.modelPosition) model.position.add(new THREE.Vector3(...config.modelPosition));
            if (config.modelRotation) model.rotation.set(...config.modelRotation);

            const overrides = chapter.materialOverrides || {};
            model.traverse(node => {
                if (!node.isMesh) return;

                let mats = Array.isArray(node.material) ? node.material : [node.material];
                mats = mats.map(m => m.clone());
                node.material = Array.isArray(node.material) ? mats : mats[0];

                mats.forEach(mat => {
                    if (mat.isMeshStandardMaterial) {
                        mat.envMapIntensity = config.envMapIntensity !== undefined ? config.envMapIntensity : 1.0;

                        if (
                            node.name.includes('Ch31') ||
                            node.name.includes('rp_sophia') ||
                            node.name.includes('Object_96') ||
                            node.name.includes('mancharacter')
                        ) {
                            mat.metalness = 0.0;
                            mat.roughness = 0.8;
                            mat.envMapIntensity = 0.1;
                        }

                        mat.needsUpdate = true;
                    }
                });

                // Classify mesh: character screen (GIF) vs curved cylinder screens (PNGs)
                let isCharScreen = false;
                let isCylScreen = false;
                if (chapter.id === '99i88ff') {
                    // Cylinder013 = the flat screen behind the characters → animated GIF
                    if (node.name === 'Cylinder013' || node.name === 'Cylinder013_1') {
                        isCharScreen = true;
                    }
                    // Cylinder019 family = the 18 curved cylinder display screens → Glass PNGs
                    else if (node.name.startsWith('Cylinder019')) {
                        isCylScreen = true;
                    }
                }

                if (isCharScreen) {
                    // Carbonfire GIF — animated, fitted to screen
                    mats.forEach(mat => {
                        mat.color.set(0xffffff);     // no dark-color multiplication
                        mat.map = this.gifTexture;
                        mat.emissiveMap = this.gifTexture;
                        mat.emissive = new THREE.Color(0xffffff);
                        mat.emissiveIntensity = 1.2;
                        mat.transparent = false;
                        mat.opacity = 1.0;
                        mat.needsUpdate = true;
                    });
                } else if (isCylScreen) {
                    // Glass Displacement PNGs — one per screen, cycling through 18
                    mats.forEach(mat => {
                        const tex = this.screenTextures[screenCounter % this.screenTextures.length];
                        screenCounter++;
                        mat.color.set(0xffffff);
                        mat.map = tex;
                        mat.emissiveMap = tex;
                        mat.emissive = new THREE.Color(0xffffff);
                        mat.emissiveIntensity = 0.9;
                        mat.transparent = false;
                        mat.opacity = 1.0;
                        mat.needsUpdate = true;
                    });
                }

                const settings = overrides[node.name];
                if (settings) {
                    mats.forEach(mat => {
                        if (!mat.isMeshStandardMaterial) return;
                        if (settings.color !== undefined) mat.color.set(settings.color);
                        if (settings.emissive !== undefined && !mat.emissiveMap) mat.emissive.set(settings.emissive);
                        if (settings.emissiveIntensity !== undefined && !mat.emissiveMap) mat.emissiveIntensity = settings.emissiveIntensity;
                        if (settings.metalness !== undefined) mat.metalness = settings.metalness;
                        if (settings.roughness !== undefined) mat.roughness = settings.roughness;
                        if (settings.wireframe !== undefined) mat.wireframe = !!settings.wireframe;
                    });
                }
            });

            this.chapterInstances.set(chapter.id, model);
            this.updateChapterCurves(chapter);
        }
    }

    updateChapterCurves(chapter) {
        const sorted = [...chapter.cameraPath].sort((a, b) => a.progress - b.progress);

        const zeroes = sorted.filter(kf => kf.progress === 0);
        if (zeroes.length > 1) {
            sorted.forEach((kf, idx) => {
                kf.progress = idx / Math.max(1, sorted.length - 1);
            });
        } else {
            for (let i = 1; i < sorted.length; i++) {
                if (sorted[i].progress <= sorted[i - 1].progress) {
                    sorted[i].progress = sorted[i - 1].progress + 0.002;
                }
            }
            if (sorted.length > 0 && sorted[sorted.length - 1].progress > 1) {
                const max = sorted[sorted.length - 1].progress;
                sorted.forEach(kf => (kf.progress /= max));
            }
        }

        if (sorted.length >= 2) {
            sorted.forEach((kf, idx) => {
                if (!kf.handleIn) {
                    const prev = sorted[idx - 1] || kf;
                    kf.handleIn = [
                        kf.position[0] + (prev.position[0] - kf.position[0]) * 0.25,
                        kf.position[1] + (prev.position[1] - kf.position[1]) * 0.25,
                        kf.position[2] + (prev.position[2] - kf.position[2]) * 0.25,
                    ];
                }
                if (!kf.handleOut) {
                    const next = sorted[idx + 1] || kf;
                    kf.handleOut = [
                        kf.position[0] + (next.position[0] - kf.position[0]) * 0.25,
                        kf.position[1] + (next.position[1] - kf.position[1]) * 0.25,
                        kf.position[2] + (next.position[2] - kf.position[2]) * 0.25,
                    ];
                }
            });

            const segments = [];
            for (let i = 0; i < sorted.length - 1; i++) {
                segments.push(new THREE.CubicBezierCurve3(
                    new THREE.Vector3(...sorted[i].position),
                    new THREE.Vector3(...sorted[i].handleOut),
                    new THREE.Vector3(...sorted[i + 1].handleIn),
                    new THREE.Vector3(...sorted[i + 1].position)
                ));
            }
            const posCurve = new THREE.CurvePath();
            segments.forEach(seg => posCurve.add(seg));
            this.curves.set(chapter.id, { posCurve, segments, sorted });
        } else if (sorted.length === 1) {
            this.curves.set(chapter.id, { sorted });
        } else {
            this.curves.delete(chapter.id);
        }
    }

    setupScroll() {
        const totalHeight = this.chapters.length * 400;
        const TRANSITION_VH = 80; // extra scroll space after 3D ends (short = no "stuck" feeling)
        document.body.style.height = (totalHeight + TRANSITION_VH) + 'vh';

        // Pixel length of the 3D section (re-evaluated on resize so it stays correct)
        this._threeDMax  = () => Math.max(1, (totalHeight / 100) * window.innerHeight - window.innerHeight);
        this._extraTotal = () => (TRANSITION_VH / 100) * window.innerHeight;
        this._transitionProgress = 0;

        window.addEventListener('scroll', () => {
            const scrollY = window.scrollY;
            const max3D = this._threeDMax();
            // 3D progress clamps at 1.0 — camera stops at end of last chapter
            this.scroll.target = Math.min(1, scrollY / max3D);
        }, { passive: true });
    }

    onResize() {
        const w = window.innerWidth;
        const h = window.innerHeight;
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
        if (this.composer) this.composer.setSize(w, h);
    }

    update(progress) {
        const currentChapter =
            this.chapters.find(c => progress >= c.startProgress && progress <= c.endProgress) ||
            this.chapters[0];

        if (this.activeChapterId !== currentChapter.id) {
            if (this.activeChapterId && this.chapterInstances.has(this.activeChapterId)) {
                this.scene.remove(this.chapterInstances.get(this.activeChapterId));
            }
            this.activeChapterId = currentChapter.id;
            const model = this.chapterInstances.get(this.activeChapterId);
            if (model) this.scene.add(model);

            const config = currentChapter.environment || {};
            // Keep canvas transparent — background is handled by CSS gradient
            this.scene.background = null;

            this.ambientLight.intensity = config.ambientIntensity ?? 0.4;
            this.directionalLight.intensity = config.directionalIntensity ?? 1.2;
            this.renderer.toneMappingExposure = config.exposure ?? 1.0;
            if (this.bloomPass) {
                // Three.js r128 UnrealBloomPass uses .strength not .intensity
                this.bloomPass.strength = config.bloomIntensity ?? 0.0;
                this.bloomPass.threshold = config.bloomThreshold ?? 0.85;
            }
        }

        const curves = this.curves.get(currentChapter.id);
        if (curves) {
            const duration = currentChapter.endProgress - currentChapter.startProgress;
            const localT = duration === 0 ? 0 : Math.max(0, Math.min(1,
                (progress - currentChapter.startProgress) / duration
            ));

            if (curves.posCurve) {
                const pos = curves.posCurve.getPointAt(localT);
                const kfs = curves.sorted;
                let i = 0;
                while (i < kfs.length - 2 && localT >= kfs[i + 1].progress) i++;
                const kfA = kfs[i];
                const kfB = kfs[i + 1] || kfA;
                const range = kfB.progress - kfA.progress;
                const alpha = range === 0 ? 0 : Math.max(0, Math.min(1, (localT - kfA.progress) / range));

                const qA = new THREE.Quaternion(...kfA.quaternion);
                const qB = new THREE.Quaternion(...kfB.quaternion);
                const fov = kfA.fov + (kfB.fov - kfA.fov) * alpha;

                this.camera.position.copy(pos);
                this.camera.quaternion.copy(qA).slerp(qB, alpha);
                this.camera.fov = fov;
                this.camera.updateProjectionMatrix();
            } else if (curves.sorted && curves.sorted[0]) {
                const kf = curves.sorted[0];
                this.camera.position.set(...kf.position);
                this.camera.quaternion.set(...kf.quaternion);
                this.camera.fov = kf.fov || 40;
                this.camera.updateProjectionMatrix();
            }
        }

        // Transition overlay
        let minDistance = 1;
        let transitionType = 'fade';
        for (let i = 0; i < this.chapters.length - 1; i++) {
            const dist = Math.abs(progress - this.chapters[i].endProgress);
            if (dist < minDistance) {
                minDistance = dist;
                transitionType = this.chapters[i].transition ? this.chapters[i].transition.type : 'fade';
            }
        }
        if (minDistance < 0.05) {
            const opacity = 1 - (minDistance / 0.05);
            this.transitionOverlay.style.opacity = opacity.toString();
            this.transitionOverlay.style.background = transitionType === 'flare' ? 'white' : 'black';
        } else {
            this.transitionOverlay.style.opacity = '0';
        }

        // Kinetic typography
        this.kineticAnimations.forEach((anim) => {
            const block = anim.block;
            const isActive = progress >= block.progress && progress < block.end;

            if (isActive && !anim.active) {
                anim.active = true;
                anim.el.style.display = 'flex';
                if (!anim.tl) anim.tl = this._createTimeline(anim);
                anim.tl.play(0);
            } else if (!isActive && anim.active) {
                anim.active = false;
                if (anim.tl) { anim.tl.pause(); anim.tl.progress(0); }
                anim.el.style.display = 'none';
            }
        });

        // Spatial hotspots
        this.hotspotElements.forEach(h => {
            if (h.visibleAt === undefined) { h.el.style.opacity = '0'; return; }
            const distance = Math.abs(progress - h.visibleAt);
            const opacity = Math.max(0, Math.min(1, (0.08 - distance) * 20));
            if (opacity <= 0) {
                h.el.style.opacity = '0';
            } else {
                const vector = h.pos.clone().project(this.camera);
                const x = (vector.x * 0.5 + 0.5) * window.innerWidth;
                const y = (-(vector.y * 0.5) + 0.5) * window.innerHeight;
                h.el.style.opacity = opacity.toString();
                h.el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
            }
        });
    }

    animate() {
        requestAnimationFrame(() => this.animate());

        const delta = this.clock.getDelta();
        if (this.mixers) this.mixers.forEach(m => m.update(delta));

        // Re-upload the current GIF frame to GPU every tick (only once image is loaded)
        if (this.gifTexture && this.gifTexture.image && this.gifTexture.image.complete) {
            this.gifTexture.needsUpdate = true;
        }

        const timeConstant = 0.48;
        const lerpFactor = 1 - Math.exp(-delta / timeConstant);
        this.scroll.offset += (this.scroll.target - this.scroll.offset) * lerpFactor;

        // Recompute transition progress every frame — avoids stale-listener race where
        // the external scroll handler fires before setupScroll's listener updates the value.
        if (this._threeDMax) {
            const max3D = this._threeDMax();
            const extra = this._extraTotal();
            this._transitionProgress = Math.max(0, Math.min(1,
                (window.scrollY - max3D) / extra
            ));
        }

        this.update(this.scroll.offset);

        if (this.composer) {
            this.composer.render();
        } else {
            this.renderer.render(this.scene, this.camera);
        }
    }
}

// Ensure class is accessible as a global regardless of module context
window.ScrollyPipeline = ScrollyPipeline;
