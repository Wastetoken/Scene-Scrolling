import "./index.css";
// @ts-ignore — large JSON asset, no TS types needed
import projectDataRaw from "@assets/project_1777741263085.json";

console.log("[init] THREE available:", typeof (window as any).THREE);
console.log("[init] ScrollyPipeline available:", typeof (window as any).ScrollyPipeline);
console.log("[init] project chapters:", (projectDataRaw as any).chapters?.length);

const BEATS: Record<string, Array<{
  id: string; progress: number; title: string; description: string;
  style: Record<string, unknown>;
}>> = {
  "99i88ff": [{
    id: "beat-ch1", progress: 0.10, title: "ENTER",
    description: "Each form alive in the frame",
    style: { titleColor: "#ffffff", descriptionColor: "#aaaaaa", textAlign: "left", fontVariant: "display", theme: "glass", accentColor: "#ffffff", layout: "full", letterSpacing: "normal", fontWeight: "bold", textGlow: true, borderWeight: 1, borderRadius: 30, padding: 40, backdropBlur: 30, entryAnimation: "fade-up" },
  }],
  "2hvzfko": [{
    id: "beat-ch2", progress: 0.47, title: "COMPUTE",
    description: "A billion decisions per frame",
    style: { titleColor: "#ffffff", descriptionColor: "#aaaaaa", textAlign: "right", fontVariant: "display", theme: "glass", accentColor: "#ffffff", layout: "full", letterSpacing: "normal", fontWeight: "bold", textGlow: true, borderWeight: 1, borderRadius: 30, padding: 40, backdropBlur: 30, entryAnimation: "fade-up" },
  }],
  "38hjqgv": [{
    id: "beat-ch3", progress: 0.82, title: "PLAY",
    description: "Where presence becomes real",
    style: { titleColor: "#ffffff", descriptionColor: "#aaaaaa", textAlign: "left", fontVariant: "display", theme: "glass", accentColor: "#ffffff", layout: "full", letterSpacing: "normal", fontWeight: "bold", textGlow: true, borderWeight: 1, borderRadius: 30, padding: 40, backdropBlur: 30, entryAnimation: "fade-up" },
  }],
};

function buildData() {
  const data = JSON.parse(JSON.stringify(projectDataRaw));
  data.chapters = data.chapters.map((ch: { id: string }) => ({
    ...ch,
    narrativeBeats: BEATS[ch.id] ?? [],
  }));
  return data;
}

function addScrollHint() {
  const hint = document.createElement("div");
  hint.id = "scroll-hint";
  hint.style.cssText = [
    "position:fixed",
    "bottom:2.5rem",
    "left:50%",
    "transform:translateX(-50%)",
    "z-index:100",
    "display:flex",
    "flex-direction:column",
    "align-items:center",
    "gap:8px",
    "pointer-events:none",
    "opacity:1",
    "transition:opacity 1s",
  ].join(";");
  hint.innerHTML = `
    <span style="color:rgba(255,255,255,0.5);font-size:10px;letter-spacing:0.25em;font-family:system-ui,sans-serif;text-transform:uppercase">Scroll</span>
    <svg width="18" height="28" viewBox="0 0 18 28" fill="none" xmlns="http://www.w3.org/2000/svg" style="animation:scrollBounce 1.6s ease-in-out infinite">
      <rect x="1" y="1" width="16" height="26" rx="8" stroke="rgba(255,255,255,0.35)" stroke-width="1.5"/>
      <rect x="7" y="5" width="4" height="7" rx="2" fill="rgba(255,255,255,0.6)" style="animation:scrollDot 1.6s ease-in-out infinite"/>
    </svg>`;
  const style = document.createElement("style");
  style.textContent = `
    @keyframes scrollBounce { 0%,100%{transform:translateY(0)} 50%{transform:translateY(4px)} }
    @keyframes scrollDot { 0%,100%{transform:translateY(0);opacity:1} 50%{transform:translateY(4px);opacity:0.4} }
  `;
  document.head.appendChild(style);
  document.body.appendChild(hint);
  window.addEventListener("scroll", () => {
    hint.style.opacity = window.scrollY > 40 ? "0" : "1";
  }, { passive: true });
}

// All remote assets Next-Scroll.html needs — fetch them into browser cache early
const NEXT_SCENE_ASSETS = [
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Tall%20skyscrapers%201.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Mid-size%20skyscrapers%203.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Tall%20skyscrapers%202.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Tall%20skyscrapers%203.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Tall%20skyscrapers%204.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Tall%20skyscrapers%205.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Mid-size%20skyscrapers%201.glb",
  "https://pub-a56d70d158b1414d83c3856ea210601c.r2.dev/Mid-size%20skyscrapers%202.glb",
  "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/kloppenheim_02_1k.hdr",
];

function preloadNextScene() {
  // Wait 3 s so the main 3D experience gets first crack at bandwidth,
  // then silently prime the cache for every asset Next-Scroll needs.
  setTimeout(() => {
    NEXT_SCENE_ASSETS.forEach(url => {
      fetch(url, { cache: "force-cache" } as RequestInit).catch(() => {});
    });
  }, 3000);
}

// SVG paths for the wipe transition (from the codepen)
const TRANSITION_PATHS = {
  unfilled:  "M 0 0 h 0 c 0 50 0 50 0 100 H 0 V 0 Z",
  inBetween: "M 0 0 h 43 c -60 55 140 65 0 100 H 0 V 0 Z",
  filled:    "M 0 0 h 100 c 0 50 0 50 0 100 H 0 V 0 Z",
};

function setupTransition(pipeline: any) {
  const svgEl  = document.getElementById("svgt-overlay") as SVGElement | null;
  const pathEl = document.getElementById("svgt-path") as SVGPathElement | null;
  if (!svgEl || !pathEl) return;

  // Wait for GSAP to be loaded by the pipeline
  const waitForGsap = (): Promise<void> =>
    new Promise(resolve => {
      if ((window as any).gsap) { resolve(); return; }
      const id = setInterval(() => {
        if ((window as any).gsap) { clearInterval(id); resolve(); }
      }, 80);
    });

  waitForGsap().then(() => {
    const gsap = (window as any).gsap;

    pathEl.setAttribute("d", TRANSITION_PATHS.unfilled);

    // Timeline: unfilled → inBetween (60% of scroll) → filled (100%)
    const tl = gsap.timeline({ paused: true })
      .to(pathEl, {
        duration: 0.6,
        ease: "power3.in",
        attr: { d: TRANSITION_PATHS.inBetween },
      }, 0)
      .to(pathEl, {
        duration: 0.4,
        ease: "power2.inOut",
        attr: { d: TRANSITION_PATHS.filled },
      }, 0.6);

    let navigated = false;
    let wipeStarted = false;

    // Poll until the user enters the transition zone (t > 0), then
    // auto-play the wipe at its natural speed and navigate on completion.
    // Do NOT try to sync the wipe to scroll position — the user can never
    // reliably reach a high scroll-fraction threshold before momentum bounce.
    (function poll() {
      const t: number = (pipeline as any)._transitionProgress ?? 0;

      if (t > 0 && !wipeStarted) {
        wipeStarted = true;
        svgEl.style.display = "block";
        // Play the full wipe (~1 s) then navigate.
        tl.eventCallback("onComplete", () => {
          if (!navigated) {
            navigated = true;
            window.location.href = "/Next-Scroll.html?instant=1";
          }
        });
        tl.play();
        return; // stop polling — animation drives it from here
      }

      requestAnimationFrame(poll);
    })();
  });
}

function launch() {
  try {
    if (typeof (window as any).ScrollyPipeline === "undefined") {
      console.error("[init] ScrollyPipeline still undefined after DOM ready — check public/ScrollyPipeline.js");
      return;
    }
    const data = buildData();
    const container = document.getElementById("root")!;
    container.style.cssText = "position:fixed;inset:0;width:100%;height:100vh;background:#000;overflow:hidden;";
    console.log("[init] launching ScrollyPipeline");
    const pipeline = new (window as any).ScrollyPipeline({ container, data });
    addScrollHint();
    setupTransition(pipeline);
    preloadNextScene();
  } catch (err) {
    console.error("[init] FATAL:", err);
    const container = document.getElementById("root")!;
    container.innerHTML = `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font-family:monospace;padding:2rem;text-align:center;white-space:pre-wrap;font-size:13px;">${String(err)}</div>`;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", launch);
} else {
  launch();
}
