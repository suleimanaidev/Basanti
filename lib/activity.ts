/**
 * Live activity runs shown inside the chat while a tool is working.
 *
 * Pure shared types + helpers (no React, no Node imports) so the server routes
 * can stream the same events the browser applies to the UI.
 */

export type ActivityKind = "web_search" | "browser" | "gmail" | "calendar" | "drive" | "pdf" | "tool";

export type StepStatus = "running" | "done" | "error" | "cancelled";

export type ActivityStep = {
  id: string;
  label: string;
  detail?: string;
  status: StepStatus;
  error?: string;
  screenshot?: string;
  startedAt: number;
  endedAt?: number;
};

export type ActivitySource = { title: string; url: string };

export type ActivityStatus = "running" | "done" | "error" | "cancelled";

export type ActivityRun = {
  id: string;
  kind: ActivityKind;
  /** Collapsed label while running, e.g. "Searching the web". */
  runningTitle: string;
  /** Collapsed label when finished, e.g. "Searched the web". */
  doneTitle: string;
  /** Collapsed label on failure, e.g. "Web search failed". */
  errorTitle: string;
  /** Collapsed label when stopped/cancelled. */
  cancelTitle: string;
  steps: ActivityStep[];
  sources?: ActivitySource[];
  status: ActivityStatus;
  startedAt: number;
  endedAt?: number;
  /** Extra summary fact, e.g. "4 sources", "3 emails". */
  meta?: string;
  error?: string;
  resultId?: string;
  /** Live answer text streamed while the LLM is writing (cleared when done). */
  streamText?: string;
};

/** Events streamed by the server routes (SSE `data:` JSON lines). */
export type ActivityEvent =
  | {
      type: "step";
      id: string;
      status: StepStatus;
      label?: string;
      detail?: string;
      screenshot?: string;
      error?: string;
    }
  | { type: "sources"; sources: ActivitySource[] }
  | { type: "delta"; text: string }
  | { type: "result"; data: unknown }
  | { type: "error"; error: string; blocked?: boolean; category?: string }
  | { type: "done" };

export function sseEvent(ev: ActivityEvent): string {
  return `data: ${JSON.stringify(ev)}\n\n`;
}

/** Apply one server event to a run, returning a new immutable run. */
export function applyActivityEvent(run: ActivityRun, ev: ActivityEvent, now: number = Date.now()): ActivityRun {
  if (ev.type === "step") {
    const idx = run.steps.findIndex((s) => s.id === ev.id);
    const prev = idx >= 0 ? run.steps[idx] : undefined;
    const status = ev.status;
    const nextStep: ActivityStep = {
      id: ev.id,
      label: ev.label ?? prev?.label ?? ev.id,
      detail: ev.detail !== undefined ? ev.detail : prev?.detail,
      screenshot: ev.screenshot ?? prev?.screenshot,
      error: status === "error" ? ev.error ?? prev?.error : undefined,
      status,
      startedAt: prev?.startedAt ?? now,
      endedAt: status === "running" ? undefined : prev?.endedAt ?? now,
    };
    const steps = prev
      ? run.steps.map((s, i) => (i === idx ? nextStep : s))
      : [...run.steps, nextStep];
    return { ...run, steps };
  }
  if (ev.type === "sources") {
    return { ...run, sources: Array.isArray(ev.sources) ? ev.sources : run.sources };
  }
  if (ev.type === "delta") {
    if (typeof ev.text !== "string" || !ev.text) return run;
    const next = ((run.streamText || "") + ev.text).slice(-24000);
    return { ...run, streamText: next };
  }
  if (ev.type === "result") {
    const data = ev.data as { resultId?: unknown } | null;
    const resultId = data && typeof data === "object" && typeof data.resultId === "string" ? data.resultId : run.resultId;
    return { ...run, resultId };
  }
  if (ev.type === "error") {
    const error = ev.error || "Request failed.";
    return {
      ...run,
      status: "error",
      error,
      endedAt: run.endedAt ?? now,
      steps: run.steps.map((s) =>
        s.status === "running" ? { ...s, status: "error", error: s.error ?? error, endedAt: now } : s
      ),
    };
  }
  if (ev.type === "done") {
    if (run.status !== "running") return run;
    return {
      ...run,
      status: "done",
      endedAt: run.endedAt ?? now,
      steps: run.steps.map((s) => (s.status === "running" ? { ...s, status: "done", endedAt: now } : s)),
    };
  }
  return run;
}

/** Force a run into a terminal state (used on abort/Stop/network errors). */
export function finishActivityRun(
  run: ActivityRun,
  status: Exclude<ActivityStatus, "running">,
  opts: { meta?: string; error?: string; now?: number } = {}
): ActivityRun {
  const now = opts.now ?? Date.now();
  const stepStatus: StepStatus = status === "done" ? "done" : status === "cancelled" ? "cancelled" : "error";
  return {
    ...run,
    status,
    endedAt: run.endedAt ?? now,
    meta: opts.meta ?? run.meta,
    error: status === "error" ? opts.error ?? run.error ?? "Request failed." : run.error,
    steps: run.steps.map((s) =>
      s.status === "running"
        ? { ...s, status: stepStatus, error: stepStatus === "error" ? opts.error ?? s.error : undefined, endedAt: now }
        : s
    ),
  };
}

/** One-line collapsed summary, e.g. "Searched the web · 4 sources · 6s". */
export function activitySummary(run: ActivityRun): string {
  const end = run.endedAt ?? run.startedAt;
  const ms = Math.max(0, end - run.startedAt);
  const duration = ms < 1000 ? "<1s" : `${Math.round(ms / 1000)}s`;
  const title =
    run.status === "error"
      ? run.errorTitle
      : run.status === "cancelled"
        ? run.cancelTitle
        : run.doneTitle;
  const parts = [title];
  if (run.meta && run.status === "done") parts.push(run.meta);
  parts.push(duration);
  return parts.join(" · ");
}

/** The step currently running (for the compact live line). */
export function currentStep(run: ActivityRun): ActivityStep | null {
  for (let i = run.steps.length - 1; i >= 0; i--) {
    if (run.steps[i].status === "running") return run.steps[i];
  }
  return null;
}
