import { useEffect, useRef } from "react";
import projectDataRaw from "@assets/project_1777741263085.json";

declare global {
  interface Window {
    ScrollyPipeline: new (opts: { container: HTMLElement; data: unknown }) => unknown;
  }
}

const NARRATIVE_BEATS = [
  {
    chapterId: "99i88ff",
    beat: {
      id: "beat-ch1",
      progress: 0.10,
      title: "ENTER",
      description: "Each form alive in the frame",
      style: {
        titleColor: "#ffffff",
        descriptionColor: "#aaaaaa",
        textAlign: "left",
        fontVariant: "display",
        theme: "glass",
        accentColor: "#ffffff",
        layout: "full",
        letterSpacing: "normal",
        fontWeight: "bold",
        textGlow: true,
        borderWeight: 1,
        borderRadius: 30,
        padding: 40,
        backdropBlur: 30,
        entryAnimation: "fade-up",
      },
    },
  },
  {
    chapterId: "2hvzfko",
    beat: {
      id: "beat-ch2",
      progress: 0.47,
      title: "COMPUTE",
      description: "A billion decisions per frame",
      style: {
        titleColor: "#ffffff",
        descriptionColor: "#aaaaaa",
        textAlign: "right",
        fontVariant: "display",
        theme: "glass",
        accentColor: "#ffffff",
        layout: "full",
        letterSpacing: "normal",
        fontWeight: "bold",
        textGlow: true,
        borderWeight: 1,
        borderRadius: 30,
        padding: 40,
        backdropBlur: 30,
        entryAnimation: "fade-up",
      },
    },
  },
  {
    chapterId: "38hjqgv",
    beat: {
      id: "beat-ch3",
      progress: 0.82,
      title: "PLAY",
      description: "Where presence becomes real",
      style: {
        titleColor: "#ffffff",
        descriptionColor: "#aaaaaa",
        textAlign: "left",
        fontVariant: "display",
        theme: "glass",
        accentColor: "#ffffff",
        layout: "full",
        letterSpacing: "normal",
        fontWeight: "bold",
        textGlow: true,
        borderWeight: 1,
        borderRadius: 30,
        padding: 40,
        backdropBlur: 30,
        entryAnimation: "fade-up",
      },
    },
  },
];

function buildProjectData() {
  const data = JSON.parse(JSON.stringify(projectDataRaw));

  const beatsByChapter = new Map(
    NARRATIVE_BEATS.map((nb) => [nb.chapterId, [nb.beat]])
  );

  data.chapters = data.chapters.map(
    (ch: { id: string; narrativeBeats?: unknown[] }) => ({
      ...ch,
      narrativeBeats: beatsByChapter.get(ch.id) ?? [],
    })
  );

  return data;
}

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const pipelineRef = useRef<unknown>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    if (pipelineRef.current) return;
    if (!window.ScrollyPipeline) return;

    const data = buildProjectData();
    pipelineRef.current = new window.ScrollyPipeline({
      container: containerRef.current,
      data,
    });
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        position: "fixed",
        inset: 0,
        width: "100%",
        height: "100vh",
        background: "#000",
        overflow: "hidden",
      }}
    />
  );
}
