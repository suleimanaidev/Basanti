"use client";

import { useState } from "react";
import { activitySummary, currentStep, type ActivityRun, type StepStatus } from "@/lib/activity";
import { MarkdownBody } from "@/components/ResultCard";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function StatusIcon({ status }: { status: StepStatus | "done" | "error" | "cancelled" }) {
  if (status === "running") {
    return <span className="activity-spinner" aria-hidden="true" />;
  }
  if (status === "done") {
    return (
      <span className="activity-check" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 6 9 17l-5-5" />
        </svg>
      </span>
    );
  }
  if (status === "cancelled") {
    return (
      <span className="activity-cancel" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
          <path d="M5 12h14" />
        </svg>
      </span>
    );
  }
  return (
    <span className="activity-error" aria-hidden="true">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
        <path d="M6 6l12 12M18 6 6 18" />
      </svg>
    </span>
  );
}

/**
 * Compact live activity indicator shown inside the chat while a tool runs.
 * Running: one muted line with a spinner and the real current server step.
 * Finished: one collapsed line ("Searched the web · 4 sources · 6s");
 * clicking expands the steps, screenshots and source links.
 */
export default function ActivityCard({ run }: { run: ActivityRun }) {
  const [open, setOpen] = useState(false);
  const running = run.status === "running";
  const step = currentStep(run);
  const liveText = step ? `${step.label}${step.detail ? ` · ${step.detail}` : ""}` : run.runningTitle;
  const summary = activitySummary(run);
  const sources = (run.sources || []).filter(
    (s, i, arr) => s.url && arr.findIndex((x) => x.url === s.url) === i
  );
  const canExpand = run.steps.length > 0 || sources.length > 0 || Boolean(run.error);

  return (
    <div
      className={`activity-card activity-card--${run.status} self-start w-full max-w-[96%]`}
      data-activity-id={run.id}
    >
      <button
        type="button"
        className="activity-line"
        onClick={() => canExpand && setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={running ? liveText : summary}
      >
        <StatusIcon status={running ? "running" : run.status} />
        <span className="activity-line-text">{running ? liveText : summary}</span>
        {canExpand && (
          <span className={`activity-chevron ${open ? "activity-chevron--open" : ""}`} aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        )}
      </button>

      {running && run.streamText && (
        <div className="activity-stream" aria-live="polite">
          <MarkdownBody content={run.streamText} />
          <span className="stream-caret inline-block w-1.5 h-3.5 align-middle bg-[var(--neon-cyan)]" />
        </div>
      )}

      {open && (
        <div className="activity-details">
          {run.error && (
            <div className="activity-run-error" dir="auto">
              {run.error}
            </div>
          )}
          <ul className="activity-steps">
            {run.steps.map((s) => (
              <li key={s.id} className={`activity-step activity-step--${s.status}`}>
                <StatusIcon status={s.status} />
                <div className="activity-step-body">
                  <div className="activity-step-label">
                    <span>{s.label}</span>
                    {s.detail && <span className="activity-step-detail" dir="auto">{s.detail}</span>}
                  </div>
                  {s.status === "error" && s.error && (
                    <div className="activity-step-error" dir="auto">{s.error}</div>
                  )}
                  {s.screenshot && (
                    <a
                      href={s.screenshot}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="activity-thumb-link"
                      title="Open screenshot"
                    >
                      <img src={s.screenshot} alt={s.label} className="activity-thumb" loading="lazy" />
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {sources.length > 0 && (
            <div className="activity-sources">
              <div className="activity-sources-title">Sources</div>
              <ul>
                {sources.map((s, i) => (
                  <li key={i}>
                    <a href={s.url} target="_blank" rel="noopener noreferrer">
                      {hostOf(s.url)}
                    </a>
                    {s.title ? <span className="activity-source-title"> — {s.title}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
