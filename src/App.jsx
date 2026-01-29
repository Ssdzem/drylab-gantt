import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toPng } from "html-to-image";

/**
 * Clean, click-safe Gantt renderer.
 * - JSON-driven tasks + milestones (/public/gantt_tasks.json)
 * - Filters by aim; milestone toggles by category
 * - Click a bar to open a portal drawer (escapes overflow/z-index issues)
 *
 * Notes:
 * - Uses t_start_month/t_end_month (and optional segments) for geometry.
 * - Uses start/end for display only.
 * - Decorative layers are pointer-events: none to avoid stealing clicks.
 */

// ---- Geometry / zoom ----
const BASE_MONTH_WIDTH = 90;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;
const LEFT_COL_WIDTH = 200;
const HEADER_H = 64;
const TRACK_H = 56;
const TRACK_GAP = 16;

// ---- Styles by aim ----
const AIM_STYLES = {
  definition: { base90: "bg-sky-500/90", hover: "hover:bg-sky-500" },
  exploration: { base90: "bg-sky-500/90", hover: "hover:bg-sky-500" },
  validation: { base90: "bg-emerald-500/90", hover: "hover:bg-emerald-500" },
  casuality: { base90: "bg-rose-500/90", hover: "hover:bg-rose-500" },
  causality: { base90: "bg-rose-500/90", hover: "hover:bg-rose-500" },
};

const MILESTONE_STYLE = {
  review: { line: "rgba(34,197,94,0.4)", dot: "#22c55e" },
  manuscript: { line: "rgba(56,189,248,0.4)", dot: "#38bdf8" },
  exam: { line: "rgba(250,204,21,0.4)", dot: "#facc15" },
  defense: { line: "rgba(251,113,133,0.4)", dot: "#fb7185" },
};
const MILESTONE_DEFAULT_STYLE = { line: "rgba(129,140,248,0.4)", dot: "#818cf8" };

const uniq = (arr) => Array.from(new Set(arr));

const LANGS = {
  en: "en",
  es: "es",
};

const UI_TEXT = {
  en: {
    language: "Language",
    aim: "Aim",
    milestones: "Milestones",
    hideMilestones: "Hide milestones",
    showMilestones: "Show milestones",
    reset: "Reset",
    fitAll: "Fit all",
    saveAsPng: "Save as PNG",
    close: "Close",
    details: "Details",
    description: "Description",
    output: "Output",
    clear: "Clear",
    noDescription: "No description.",
    noDeliverables: "No deliverables.",
    footerVerb: "Put",
  },
  es: {
    language: "Idioma",
    aim: "Enfoque",
    milestones: "Hitos",
    hideMilestones: "Ocultar hitos",
    showMilestones: "Mostrar hitos",
    reset: "Reiniciar",
    fitAll: "Ajustar todo",
    saveAsPng: "Guardar PNG",
    close: "Cerrar",
    details: "Detalles",
    description: "Descripción",
    output: "Entregables",
    clear: "Limpiar",
    noDescription: "Sin descripción.",
    noDeliverables: "Sin entregables.",
    footerVerb: "Coloca",
  },
};

const AIM_LABELS = {
  en: {
    definition: "Definition",
    exploration: "Exploration",
    validation: "Clinical Association",
    causality: "Causality",
    casuality: "Causality",
  },
  es: {
    definition: "Definición",
    exploration: "Exploración",
    validation: "Asociación Clinica",
    causality: "Causalidad",
    casuality: "Causalidad",
  },
};

const MILESTONE_LABELS = {
  en: {
    review: "Review",
    manuscript: "Manuscript",
    exam: "Exam",
    defense: "Defense",
  },
  es: {
    review: "Tutoría",
    manuscript: "Artículo",
    exam: "Examen",
    defense: "Defensa",
  },
};

function labelCategory(category, lang) {
  const key = String(category || "").toLowerCase();
  return MILESTONE_LABELS[lang]?.[key] || category || "";
}

function labelAim(aim, lang) {
  const key = String(aim || "").toLowerCase();
  return AIM_LABELS[lang]?.[key] || aim || "";
}

function labelMilestone(milestone, lang) {
  const key = String(milestone?.category || "").toLowerCase();
  const base = MILESTONE_LABELS[lang]?.[key];
  if (!base) return milestone?.title || "";

  const title = String(milestone?.title || "").trim();
  const suffix = title ? ` — ${title}` : "";
  return `${base}${suffix}`;
}

function parseDescription(text) {
  if (!text) return [];
  return String(text)
    .replace(/\n+/g, " ")
    .split(/(?:•|—|;|\.)\s+/g)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseOutputs(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String).map((s) => s.trim()).filter(Boolean);
  return String(val)
    .replace(/\n+/g, " ")
    .split(/\s*(?:,|;|\band\b)\s*/gi)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Parse "YYYY-MM-DD" as local date (avoid UTC shift)
function parseLocalYMD(ymd) {
  if (!ymd) return null;
  const [y, m, d] = String(ymd).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const LS_KEY = "gantt.output.progress.v3";
const loadProgress = () => {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};
const saveProgress = (obj) => {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(obj));
  } catch {}
};

function buildMonths(baseDate, count) {
  const arr = [];
  const d0 = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
  for (let i = 0; i < count; i++) {
    const d = new Date(d0.getFullYear(), d0.getMonth() + i, 1);
    arr.push({
      year: d.getFullYear(),
      month: d.getMonth(),
      label: d.toLocaleString(undefined, { month: "short" }),
    });
  }
  return arr;
}

function getTaskMonthBounds(task) {
  const starts = [];
  const endsInc = [];

  if (typeof task.t_start_month === "number") starts.push(task.t_start_month);
  if (typeof task.t_end_month === "number") endsInc.push(task.t_end_month + 1);

  if (Array.isArray(task.segments) && task.segments.length) {
    for (const seg of task.segments) {
      if (typeof seg.start_month === "number") starts.push(seg.start_month);
      if (typeof seg.end_month === "number") endsInc.push(seg.end_month + 1);
    }
  }

  if (!starts.length && typeof task.t_start_month === "number") starts.push(task.t_start_month);
  if (!endsInc.length && typeof task.t_start_month === "number") endsInc.push(task.t_start_month + 1);

  if (!starts.length) return { start: 0, endInc: 1 };
  return { start: Math.min(...starts), endInc: Math.max(...endsInc) };
}

export default function App() {
  const [lang, setLang] = useState(LANGS.es);
  const [tasks, setTasks] = useState([]);
  const [milestones, setMilestones] = useState([]);
  const [zoom, setZoom] = useState(1);
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState("desc");
  const [progress, setProgress] = useState({});
  const [activeAims, setActiveAims] = useState(new Set());
  const [showMilestones, setShowMilestones] = useState(true);
  const [activeCategories, setActiveCategories] = useState(new Set());

  const t = UI_TEXT[lang] || UI_TEXT.en;

  const timelineRef = useRef(null);

  useEffect(() => {
    setProgress(loadProgress());
  }, []);
  useEffect(() => {
    saveProgress(progress);
  }, [progress]);

  // Load JSON
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/gantt_tasks.json", { cache: "no-store" });
        if (!res.ok) throw new Error("Failed to load /gantt_tasks.json");
        const data = await res.json();

        const taskArr = Array.isArray(data?.tasks) ? data.tasks : Array.isArray(data) ? data : [];
        const milestoneArr = Array.isArray(data?.milestones) ? data.milestones : [];

        setTasks(taskArr);
        setMilestones(milestoneArr);

        setActiveAims(new Set(uniq(taskArr.map((d) => d.aim).filter(Boolean))));
        setActiveCategories(new Set(uniq(milestoneArr.map((m) => m.category).filter(Boolean))));
      } catch (e) {
        console.error(e);
        setTasks([]);
        setMilestones([]);
      }
    })();
  }, []);

  const monthWidth = Math.max(1, Math.round(BASE_MONTH_WIDTH * zoom));

  const aims = useMemo(() => uniq(tasks.map((t) => t.aim).filter(Boolean)), [tasks]);
  const categories = useMemo(
    () => uniq(milestones.map((m) => m.category).filter(Boolean)),
    [milestones]
  );

  const filteredTasks = useMemo(
    () => tasks.filter((t) => activeAims.has(t.aim)),
    [tasks, activeAims]
  );

  const visibleMilestones = useMemo(() => {
    if (!showMilestones) return [];
    return milestones.filter((m) => !m.category || activeCategories.has(m.category));
  }, [milestones, showMilestones, activeCategories]);

  // Determine base month for header labels (min start date among tasks+milestones)
  const minStartDate = useMemo(() => {
    const dates = [];
    for (const t of tasks) {
      const dt = parseLocalYMD(t.start);
      if (dt) dates.push(dt);
    }
    for (const m of milestones) {
      const dt = parseLocalYMD(m.date || m.start);
      if (dt) dates.push(dt);
    }
    if (!dates.length) return new Date();
    const min = dates.reduce((a, b) => (b < a ? b : a));
    return new Date(min.getFullYear(), min.getMonth(), 1);
  }, [tasks, milestones]);

  // Months count from max month index among tasks/milestones (expects t_*_month present)
  const monthsCount = useMemo(() => {
    const endpoints = [];
    for (const t of tasks) {
      if (typeof t.t_end_month === "number") endpoints.push(t.t_end_month);
      if (Array.isArray(t.segments)) {
        for (const seg of t.segments) {
          if (typeof seg.end_month === "number") endpoints.push(seg.end_month);
        }
      }
    }
    for (const m of milestones) {
      if (typeof m.t_start_month === "number") endpoints.push(m.t_start_month);
      if (typeof m.t_end_month === "number") endpoints.push(m.t_end_month);
    }
    if (!endpoints.length) return 0;
    return Math.max(...endpoints) + 1;
  }, [tasks, milestones]);

  const monthsArr = useMemo(() => buildMonths(minStartDate, monthsCount), [minStartDate, monthsCount]);

  const yearSpans = useMemo(() => {
    if (!monthsArr.length) return [];
    const spans = [];
    let currentYear = monthsArr[0].year;
    let startIndex = 0;
    for (let i = 0; i < monthsArr.length; i++) {
      if (monthsArr[i].year !== currentYear) {
        spans.push({ year: currentYear, startIndex, endIndex: i - 1 });
        currentYear = monthsArr[i].year;
        startIndex = i;
      }
    }
    spans.push({ year: currentYear, startIndex, endIndex: monthsArr.length - 1 });
    return spans;
  }, [monthsArr]);

  // Group tasks by aim (stable order from filteredTasks)
  const groups = useMemo(() => {
    const byAim = new Map();
    for (const t of filteredTasks) {
      if (!byAim.has(t.aim)) byAim.set(t.aim, []);
      byAim.get(t.aim).push(t);
    }
    const order = uniq(filteredTasks.map((t) => t.aim));
    return order.map((aim) => ({ aim, items: byAim.get(aim) || [] }));
  }, [filteredTasks]);

  // Vertical layout
  const rowsPerGroup = groups.map((g) => g.items.length);
  const topOffsets = rowsPerGroup.reduce((acc, _n, i) => {
    const prev = acc[i - 1] || 0;
    acc[i] = prev + (i === 0 ? 0 : rowsPerGroup[i - 1] * (TRACK_H + TRACK_GAP));
    return acc;
  }, []);
  const totalRows = rowsPerGroup.reduce((a, b) => a + b, 0);
  const totalHeight = HEADER_H + totalRows * (TRACK_H + TRACK_GAP) + 60;
  const totalWidth = LEFT_COL_WIDTH + monthsCount * monthWidth;

  // Milestone label layout (bottom)
  const milestoneLayouts = useMemo(() => {
    if (!visibleMilestones.length || !monthsCount) return [];
    const baseY = totalHeight - 24;
    const laneHeight = 18;
    const padding = 8;

    const layouts = [];
    const lanes = [];

    const sorted = [...visibleMilestones].sort((a, b) => {
      const ai = typeof a.t_start_month === "number" ? a.t_start_month : 0;
      const bi = typeof b.t_start_month === "number" ? b.t_start_month : 0;
      return ai - bi;
    });

    sorted.forEach((m) => {
      const idx = typeof m.t_start_month === "number" ? m.t_start_month : 0;
      const xCenter = LEFT_COL_WIDTH + idx * monthWidth + monthWidth / 2;
      const title = labelMilestone(m, lang);
      const approxWidth = Math.max(40, title.length * 6.5 + 20);
      const minLeft = LEFT_COL_WIDTH + 4;

      let left = xCenter - approxWidth - 6;
      if (left < minLeft) left = minLeft;
      const right = left + approxWidth;

      let laneIndex = 0;
      while (laneIndex < lanes.length && lanes[laneIndex] + padding > left) laneIndex++;
      if (laneIndex >= lanes.length) lanes.push(right);
      else lanes[laneIndex] = right;

      const top = baseY - laneIndex * laneHeight;
      layouts.push({ milestone: m, xCenter, left, top, width: approxWidth });
    });

    return layouts;
  }, [visibleMilestones, monthsCount, monthWidth, totalHeight]);

  // UI actions
  const toggleAim = (aim) =>
    setActiveAims((prev) => {
      const n = new Set(prev);
      n.has(aim) ? n.delete(aim) : n.add(aim);
      return n;
    });

  const resetFilters = () => setActiveAims(new Set(aims));

  const toggleCategory = (cat) =>
    setActiveCategories((prev) => {
      const n = new Set(prev);
      n.has(cat) ? n.delete(cat) : n.add(cat);
      return n;
    });

  const zoomToFit = () => {
    if (!timelineRef.current) return;
    const vp = timelineRef.current.clientWidth || window.innerWidth;

    const taskSet = filteredTasks.length ? filteredTasks : tasks;
    const starts = [];
    const endsInc = [];

    for (const t of taskSet) {
      const { start, endInc } = getTaskMonthBounds(t);
      starts.push(start);
      endsInc.push(endInc);
    }
    for (const m of milestones) {
      if (typeof m.t_start_month === "number") {
        starts.push(m.t_start_month);
        endsInc.push(m.t_start_month + 1);
      }
    }
    if (!starts.length) return;

    const minStart = Math.min(...starts);
    const maxEndInc = Math.max(...endsInc);
    const spanMonths = Math.max(1, maxEndInc - minStart);
    const z = (vp - LEFT_COL_WIDTH) / (spanMonths * BASE_MONTH_WIDTH);
    setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)));
  };

  const saveAsPNG = async () => {
    if (!timelineRef.current) return;
    try {
      const dataUrl = await toPng(timelineRef.current, { pixelRatio: 2, backgroundColor: "#0a0a0a" });
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = "gantt.png";
      a.click();
    } catch (e) {
      console.error(e);
      alert("PNG export failed. Try reducing zoom/viewport.");
    }
  };

  // Checklist helpers
  const setItemChecked = (taskId, itemText, checked) => {
    setProgress((prev) => {
      const next = { ...prev };
      next[taskId] = next[taskId] ? { ...next[taskId] } : {};
      if (checked) next[taskId][itemText] = true;
      else delete next[taskId][itemText];
      return next;
    });
  };
  const clearChecklist = (taskId) =>
    setProgress((p) => {
      const n = { ...p };
      delete n[taskId];
      return n;
    });

  return (
    <div className="min-h-screen w-full bg-neutral-950 text-neutral-100 p-6">
      {/* Header */}
      <div className="mb-6 flex flex-col md:flex-row md:items-end md:justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-semibold tracking-tight">
            Program Timeline — Interactive Gantt
          </h1>
          <p className="text-neutral-400 mt-1">Aim filter • Years + months header • Milestones • Click bars for details</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2">
            <span className="text-sm text-neutral-400">{t.language}</span>
            <button
              type="button"
              onClick={() => setLang((v) => (v === LANGS.es ? LANGS.en : LANGS.es))}
              className="rounded-lg border border-neutral-800 bg-neutral-950 px-2.5 py-1 text-xs hover:bg-neutral-800"
              aria-label="Toggle language"
            >
              {lang === LANGS.es ? "ES" : "EN"}
            </button>
          </div>
          <div className="flex items-center gap-2 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2">
            <span className="text-sm text-neutral-400">Zoom</span>
            <input
              type="range"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(parseFloat(e.target.value))}
              className="accent-indigo-500 w-36"
            />
          </div>
          <button onClick={zoomToFit} className="rounded-xl border border-neutral-800 bg-neutral-900 px-3 py-2 text-sm hover:bg-neutral-800">
            {t.fitAll}
          </button>
          <button onClick={saveAsPNG} className="rounded-xl border border-neutral-800 bg-neutral-900 px-3 py-2 text-sm hover:bg-neutral-800">
            {t.saveAsPng}
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-neutral-400">{t.aim}</span>
        {aims.map((aim) => (
          <button
            key={aim}
            onClick={() => toggleAim(aim)}
            className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-all ${
              activeAims.has(aim)
                ? "border-neutral-700 bg-neutral-900 hover:bg-neutral-800"
                : "border-neutral-800 bg-neutral-950 opacity-60 hover:opacity-80"
            }`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${aim === "validation" ? "bg-emerald-500" : "bg-sky-500"}`} />
            {labelAim(aim, lang)}
          </button>
        ))}
        <button onClick={resetFilters} className="ml-2 rounded-full border border-neutral-800 bg-neutral-900 px-2.5 py-1 text-xs hover:bg-neutral-800">
          {t.reset}
        </button>
      </div>

      {/* Milestones */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-xs uppercase tracking-wider text-neutral-400">{t.milestones}</span>
        <button
          onClick={() => setShowMilestones((v) => !v)}
          className={`rounded-full border px-3 py-1.5 text-xs transition-all ${
            showMilestones ? "border-neutral-700 bg-neutral-900 hover:bg-neutral-800" : "border-neutral-800 bg-neutral-950 opacity-60 hover:opacity-80"
          }`}
        >
          {showMilestones ? t.hideMilestones : t.showMilestones}
        </button>
        {showMilestones &&
          categories.map((cat) => {
            const style = MILESTONE_STYLE[cat] || MILESTONE_DEFAULT_STYLE;
            return (
              <button
                key={cat}
                onClick={() => toggleCategory(cat)}
                className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-all ${
                  activeCategories.has(cat)
                    ? "border-neutral-700 bg-neutral-900 hover:bg-neutral-800"
                    : "border-neutral-800 bg-neutral-950 opacity-60 hover:opacity-80"
                }`}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: style.dot }} />
                {labelCategory(cat, lang)}
              </button>
            );
          })}
      </div>

      {/* Timeline */}
      <div ref={timelineRef} className="relative overflow-auto rounded-2xl border border-neutral-800 bg-neutral-900 shadow-2xl">
        <div className="relative" style={{ minWidth: totalWidth, minHeight: totalHeight }}>
          {/* Sticky top header */}
          <div className="sticky top-0 z-20 flex items-stretch bg-neutral-900/95 backdrop-blur border-b border-neutral-800" style={{ height: HEADER_H }}>
            <div className="flex items-center justify-start px-4 text-sm text-neutral-300" style={{ width: LEFT_COL_WIDTH }}>
              {t.aim}
            </div>

            <div className="relative flex-1">
              <div className="absolute top-0 left-0 right-0 h-7 border-b border-neutral-800/60">
                {yearSpans.map((span) => (
                  <div
                    key={span.year}
                    className="absolute flex items-center justify-center text-xs font-medium text-neutral-300"
                    style={{ left: span.startIndex * monthWidth, width: (span.endIndex - span.startIndex + 1) * monthWidth }}
                  >
                    {span.year}
                  </div>
                ))}
              </div>
              <div className="absolute left-0 right-0 bottom-0 top-7 flex">
                {monthsArr.map((m, i) => (
                  <div key={i} className="flex items-center justify-center text-xs text-neutral-400" style={{ width: monthWidth }}>
                    {m.label}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Decorative grid lines (pointer-events none to avoid stealing clicks) */}
          {Array.from({ length: monthsCount + 1 }, (_, i) => (
            <div
              key={`grid-${i}`}
              className="absolute border-l border-neutral-800/70 pointer-events-none"
              style={{ top: HEADER_H, bottom: 0, left: LEFT_COL_WIDTH + i * monthWidth, width: 0 }}
            />
          ))}

          {/* Milestone vertical lines (pointer-events none) */}
          {milestoneLayouts.map(({ milestone, xCenter }) => {
            const style = MILESTONE_STYLE[milestone.category] || MILESTONE_DEFAULT_STYLE;
            return (
              <div
                key={`ms-line-${milestone.id}`}
                className="absolute pointer-events-none"
                style={{ left: xCenter, top: HEADER_H, bottom: 8, borderLeft: `2px dashed ${style.line}` }}
              />
            );
          })}

          {/* Left sticky aim blocks (not interactive) */}
          {groups.map((g, gi) => {
            const groupTop = HEADER_H + (topOffsets[gi] || 0);
            const groupH = g.items.length * (TRACK_H + TRACK_GAP);
            return (
              <div key={`aim-${g.aim}`} className="sticky left-0 z-10 pointer-events-none" style={{ top: groupTop }}>
                <div
                  className="flex items-center justify-start px-4 text-sm font-medium text-neutral-200 border-r border-neutral-800 bg-neutral-900/95 backdrop-blur rounded-r-xl"
                  style={{ width: LEFT_COL_WIDTH, height: groupH }}
                >
                  {labelAim(g.aim, lang)}
                </div>
              </div>
            );
          })}

          {/* Bars */}
          {groups.map((g, gi) => {
            const style = AIM_STYLES[g.aim] || AIM_STYLES.exploration;
            return g.items.map((item, idx) => {
              const rowTop = HEADER_H + (topOffsets[gi] || 0) + idx * (TRACK_H + TRACK_GAP);
              const segments =
                Array.isArray(item.segments) && item.segments.length
                  ? item.segments
                  : [
                      {
                        start_month: item.t_start_month || 0,
                        end_month: typeof item.t_end_month === "number" ? item.t_end_month : item.t_start_month || 0,
                      },
                    ];

              const segStarts = segments.map((s) => s.start_month);
              const segEnds = segments.map((s) => s.end_month);
              const minSegStart = Math.min(...segStarts);
              const maxSegEnd = Math.max(...segEnds);

              const left = LEFT_COL_WIDTH + minSegStart * monthWidth + 4;
              const width = (maxSegEnd - minSegStart + 1) * monthWidth - 12;
              const top = rowTop + 8;

              return (
                <div key={item.id} className="absolute" style={{ top, left, width, height: TRACK_H, zIndex: 5 }}>
                  {/* Click capture layer */}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelected(item);
                      setTab("desc");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelected(item);
                        setTab("desc");
                      }
                    }}
                    className="absolute inset-0 rounded-xl outline-offset-2 focus:outline focus:outline-2 focus:outline-indigo-400 cursor-pointer"
                    style={{ pointerEvents: "auto" }}
                    title={item.title}
                  >
                    <div className="relative h-full w-full pointer-events-none">
                      {segments.map((seg, segIdx) => {
                        const segLeft = LEFT_COL_WIDTH + seg.start_month * monthWidth + 4;
                        const segWidth = (seg.end_month - seg.start_month + 1) * monthWidth - 12;
                        const insetLeft = segLeft - left;
                        return (
                          <div
                            key={`${item.id}-seg-${segIdx}`}
                            className={`absolute inset-y-0 rounded-xl shadow-lg ${style.base90} ${style.hover} transition-[filter,transform]`}
                            style={{ left: insetLeft, width: segWidth }}
                          >
                            <div className="h-full w-full rounded-xl bg-gradient-to-br from-white/10 to-black/10" />
                          </div>
                        );
                      })}

                      {/* Title (inside; you'll shorten titles anyway) */}
                      <div className="absolute inset-0 flex items-center px-3">
                        <span className="text-sm font-semibold tracking-tight drop-shadow truncate text-white">
                          {item.title}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            });
          })}

          {/* Milestone labels */}
          {milestoneLayouts.map(({ milestone, left, top, width }) => {
            const style = MILESTONE_STYLE[milestone.category] || MILESTONE_DEFAULT_STYLE;
            return (
              <div key={`ms-label-${milestone.id}`} className="absolute pointer-events-none" style={{ left, top, width, zIndex: 10 }}>
                <div className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-neutral-900/95 border border-neutral-700 whitespace-nowrap flex items-center gap-1">
                  <span className="inline-block w-1.5 h-1.5 rounded-full" style={{ backgroundColor: style.dot }} />
                  {milestone.title}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer */}
      <div className="mt-6 text-xs text-neutral-500">
        {t.footerVerb} <code>gantt_tasks.json</code> in <code>/public</code> with <code>{"{ tasks: [...], milestones: [...] }"}</code>.
      </div>

      {/* Portal drawer (reliable for overflow/stacking-context issues) */}
      {selected &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[9998] bg-black/40 backdrop-blur-[2px]"
              onClick={() => setSelected(null)}
            />
            <aside className="fixed right-0 top-0 z-[9999] h-full w-full max-w-xl border-l border-neutral-800 bg-neutral-950/95 backdrop-blur-xl shadow-2xl">
              <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800">
                <div>
                  <div className="text-sm text-neutral-400">{selected?.aim ? labelAim(selected?.aim, lang) : t.details}</div>
                  <div className="text-lg font-semibold line-clamp-2">{selected?.title}</div>
                  <div className="text-xs text-neutral-400 mt-1">
                    {parseLocalYMD(selected?.start)?.toLocaleDateString()} – {parseLocalYMD(selected?.end)?.toLocaleDateString()}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-sm hover:bg-neutral-800"
                >
                  {t.close}
                </button>
              </div>

              <div className="px-5 py-5 space-y-6 overflow-y-auto h-[calc(100%-60px)]">
                <div className="inline-flex rounded-lg border border-neutral-800 bg-neutral-900 p-1">
                  <button
                    type="button"
                    onClick={() => setTab("desc")}
                    className={`px-3 py-1.5 text-sm rounded-md ${tab === "desc" ? "bg-neutral-800" : "hover:bg-neutral-800/60"}`}
                  >
                    {t.description}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("out")}
                    className={`px-3 py-1.5 text-sm rounded-md ${tab === "out" ? "bg-neutral-800" : "hover:bg-neutral-800/60"}`}
                  >
                    {t.output}
                  </button>
                </div>

                {tab === "desc" && (
                  <ul className="list-disc pl-5 space-y-1">
                    {parseDescription(selected?.description).length ? (
                      parseDescription(selected?.description).map((d, i) => (
                        <li key={i} className="text-neutral-200">
                          {d}
                        </li>
                      ))
                    ) : (
                      <li className="text-neutral-400">{t.noDescription}</li>
                    )}
                  </ul>
                )}

                {tab === "out" && (
                  <div>
                    <div className="mb-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => clearChecklist(selected.id)}
                        className="rounded-md border border-neutral-800 bg-neutral-900 px-2.5 py-1 text-xs hover:bg-neutral-800"
                      >
                        {t.clear}
                      </button>
                    </div>
                    <ul className="space-y-2">
                      {parseOutputs(selected?.deliverables).length ? (
                        parseOutputs(selected?.deliverables).map((o, i) => {
                          const checked = !!progress?.[selected.id]?.[o];
                          return (
                            <li key={i} className="flex items-start gap-2">
                              <input
                                id={`o-${selected.id}-${i}`}
                                type="checkbox"
                                className="mt-1 h-4 w-4 accent-indigo-500"
                                checked={checked}
                                onChange={(e) => setItemChecked(selected.id, o, e.target.checked)}
                              />
                              <label
                                htmlFor={`o-${selected.id}-${i}`}
                                className={`text-neutral-200 ${checked ? "line-through text-neutral-400" : ""}`}
                              >
                                {o}
                              </label>
                            </li>
                          );
                        })
                      ) : (
                        <li className="text-neutral-400">{t.noDeliverables}</li>
                      )}
                    </ul>
                  </div>
                )}
              </div>
            </aside>
          </>,
          document.body
        )}
    </div>
  );
}
