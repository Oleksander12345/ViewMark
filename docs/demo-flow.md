# ViewMark — Recommended Demo Flow

Use this script when demoing ViewMark to a designer, a client, or an
investor. The dashboard and viewer are arranged so the order below is
the path of least resistance.

> **Pre-demo rehearsal.** Before any live demo, run
> [`demo-smoke-test.md`](demo-smoke-test.md) — a 15-minute,
> command-by-command verification that every product surface still
> works on a fresh checkout. Demo-day red flags should surface during
> the rehearsal, not in front of a designer.

## TL;DR

> "Upload a 3D interior scene, get a browser review link, automatic
> scene QA, 3D issue pins, and AI recommendations."

## Before you start

- `pnpm dev` running (api + worker + max-converter-worker + web).
- For the AI summary step, `ANTHROPIC_API_KEY` set in
  `apps/worker/.env` and `apps/api/.env`. Without a key, the AI step
  cleanly degrades to a "AI is offline" notice — useful to show the
  fail-safe but less impressive than the real summary.
- Append `?dev=1` to any dashboard URL to enable the in-page
  **Demo checklist** card (auto-ticks as you progress). Dev-only.

## The flow

| # | What you do | What ViewMark shows |
|---|---|---|
| 1 | **Upload a model** (`.glb`, `.gltf`, or `.max`) | Model section updates with a row; status starts at `UPLOADING` → `OPTIMIZING` → `READY` (GLB) or `QUEUED` → `CONVERTING` → `OPTIMIZING` → `READY` (.max). |
| 2 | **Wait for conversion** | The Intelligence Overview chip "Conversion" flips from yellow to green. Polling is automatic — no manual refresh. |
| 3 | **Open the Conversion Report** | Collapsible advanced section: provider used, duration, byte sizes, logs / details. For `.max` shows the 3ds Max batch pathway. |
| 4 | **Review Scene Health** | Intelligence Overview shows Good / Medium / Heavy at a glance. Click into Scene Metadata for the heaviest meshes. |
| 5 | **Review Design QA issues** | Issues panel groups Critical → Warning → Info, filterable by status / severity / source. Each issue is resolvable / ignorable. |
| 6 | **Generate the AI Review Summary** | Click **Generate AI summary** (or **Regenerate** if already present). Card renders priority, recommendations, risk areas, and a client-friendly note. |
| 7 | **Open the viewer** | Use the **Create Client Review Link** button in the project header. Opens a public viewer that needs no account. |
| 8 | **Add a client comment** | Click the model in the viewer → pin appears → write a note → submit. Comment also shows up in the dashboard's Client Comments section. |
| 9 | **Resolve an issue or comment** | From the dashboard, mark an issue **Resolve** or a comment **Resolve**. The Demo checklist ticks the last item. |

## Notable polish

- **AI summary lives in its own premium card** with a violet accent — not buried in the Issues list.
- **Conversion Report and Scene Metadata are collapsed by default** — they're there for designers who want the deep read, but they don't clutter the first impression.
- **Public viewer never sees the AI summary**, internal logs, or absolute paths. It only carries what a client needs.
- **Failed conversions stay visible** — they don't get pushed behind a disclosure. The Intelligence Overview chip turns red with the reason.

## Common questions, short answers

- **"Does ViewMark host the .max conversion?"** — No: `.max` requires a Windows host running 3ds Max. In dev/demo we use a mocked converter that copies a sample `.glb` so the rest of the flow is exercisable on macOS / Linux. Real conversion architecture is documented in `docs/windows-max-testing-checklist.md`.
- **"How does the AI step stay safe?"** — Strict prompt guardrails (no legal claims, no verdicts, no host paths), structured-output validation, dedup persistence, prompt versioning. Full surface in `docs/ai-summary.md`.
- **"Can I run a demo without an API key?"** — Yes. The AI card shows "AI is offline" with a one-line reason; everything else (conversion, scene health, issues, viewer pins, comments) is unchanged.

## Dev-only: Demo checklist

Add `?dev=1` to the project URL:

```
http://localhost:3000/dashboard/projects/<projectId>?dev=1
```

A purple dashed card appears at the bottom of the page. Items tick as you progress through the flow, so a demo-er can glance at it for an instant "you are here" indicator. Hidden in production / for clients.
