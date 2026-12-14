# dsh-task-progress

[简体中文](README.md) | English

A task-progress floating window plugin for DeepSeek Harness (DSH). It shows running Agent sessions, parallel background jobs, and download progress live in a **separate desktop window**.

![Design preview of the task-progress window](docs/preview.png)

> The image is a design preview (illustration); the actual UI is whatever the running plugin renders.

- **Separate floating window**: its own Electron process and OS window; can be dragged outside the DSH main window, pinned on top, and remembers its position and size.
- **Live, no polling**: the Host aggregates `agent/status` and `ctx.jobs` events and pushes snapshots over a local `127.0.0.1` HTTP + SSE endpoint.
- **Download progress**: reads background job output and parses progress lines from curl (`-#` and the default meter), wget, and aria2c, showing a percentage bar, downloaded/total size, speed, ETA, and a live total-speed chart.
- **Parallel tasks**: running sessions/subagents (with todo step progress) and other background jobs.
- **Completed list**: collapsible; stop one job or stop all (two-press confirmation).
- **Neon-style UI**: glowing progress head, completion states, breathing glow, and other animations; incremental DOM updates keep animations smooth.
- **Responsive scaling**: the whole layout scales proportionally with the window size.

## Installation

Install the local directory through DSH's plugin manager (Plugins → Add plugin pointing at this directory), or add this to your profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: task-progress
      name: '@local/task-progress'
      config: {}
```

Restart DeepSeek Harness after installation so the Host module loads and the detached window appears.

### Requirements

A separate Electron runtime is required (the packaged DSH executable cannot be reused). Resolution order:

1. Environment variable `DSH_TASKPROGRESS_ELECTRON_PATH`
2. `$DSH_HOME/electron/electron.exe` (Windows; macOS: `Electron.app/Contents/MacOS/Electron`; Linux: `electron`)

Machines that already installed [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) with an Electron download will reuse `$DSH_HOME/electron`.

## Known limitations

- Background jobs do **not** support pause/resume; the UI button actually stops (kills) the job.
- Byte-level download progress comes from background job output, so only commands started with `run_in_background` (or promoted to background on timeout) show a progress bar.
- Subagent step progress comes from the session todo list and is available only for sessions whose projections can be read; others show “Running”.

## Layout

```
index.js            Host plugin: aggregates progress, local HTTP/SSE server, launches the window
helper/main.cjs     Electron main process (frameless always-on-top window, bounds persistence)
helper/preload.cjs  Window control bridge (minimize/close/always-on-top)
window/             Window page (vanilla JS + CSS, no build step)
locale/             Plugin Manager metadata (en/zh)
docs/DETAIL.md      Plugin detail page
```
