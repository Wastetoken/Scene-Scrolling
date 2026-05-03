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
    new (window as any).ScrollyPipeline({ container, data });
    addScrollHint();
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
