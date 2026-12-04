---
name: antigravity-wrapped
description: Use when someone says "antigravity wrapped", "/antigravity-wrapped", "my Antigravity Wrapped", "my year in Antigravity", or asks for a Spotify Wrapped-style recap of how they used Google Antigravity. Reads local Antigravity history on this computer (CLI, App 2.0, and IDE transcripts, SQLite summaries, and history.jsonl), then builds a single-file interactive Wrapped story page with procedural music, a guess-the-hours quiz, an Antigravity personality, and a shareable 1080x1920 summary card. Nothing is uploaded.
---

# Antigravity Wrapped

One command turns a person's local Google Antigravity history into a Spotify Wrapped-style story: up to 23 full-screen animated slides with a live Web Audio soundtrack, a guess-the-hours quiz, and a 1080x1920 share card in four colorways. Everything runs locally on their machine — no API key, no npm install, no upload.

It reads all local Antigravity surfaces automatically:

- **Antigravity App / IDE** (`~/.gemini/antigravity/`)
- **Antigravity CLI (`agy`)** (`~/.gemini/antigravity-cli/`)
- **Antigravity IDE** (`~/.gemini/antigravity-ide/`, when present)
- Any custom directory passed via `--dir` or `ANTIGRAVITY_APP_DATA_DIR`

Conversations are deduplicated by ID across surfaces, and older sessions without `transcript.jsonl` are backfilled from `conversation_summaries.db` and `history.jsonl` so the whole year is represented.

## Run it

1. Check Node is installed (18 or newer; 22.5+ recommended for built-in `node:sqlite`):

   ```bash
   node --version
   ```

   If missing, tell the user to install Node LTS from nodejs.org and stop.

2. Build the Wrapped page. Pass any options the user asked for (`--year`, `--name`, `--dir`, `--out`, `--no-open`). Note that reading `~/.gemini/antigravity*` outside the current workspace may require running outside the terminal sandbox.

   ```bash
   node "<this skill folder>/scripts/wrapped.mjs"
   ```

   - Progress prints to `stderr` and the finished HTML path prints to `stdout`, then opens automatically in the browser.
   - Default output directory: `~/antigravity-wrapped/` (`antigravity-wrapped-<year>.html` and `antigravity-wrapped-<year>.json`).
   - `--no-open` skips opening the browser. `--out <dir>` changes the output directory.
   - `--year 2025` builds a previous year if local history reaches back that far.

3. Read the JSON written next to the page (`antigravity-wrapped-<year>.json`) and share a short teaser without spoiling the biggest reveals (mention their active hours or days, top model, and that a personality + share card await at the end). Give them the HTML path and remind them to turn sound on and tap through.

## What's in the story

Cover, intro, first prompt of the year (typed out), days active as twelve mini calendars with longest streak, guess-the-hours quiz, hours in Antigravity (wall-clock vs parallel agent hours), prompts and words as a shelf of novels, top model reveal, top workspaces, mission control (CLI vs App/IDE sessions, subagents, swarms, artifacts, images), most-played skills/commands, Antigravity's toolbox, use-case genres, top languages, your Antigravity clock, biggest day, the receipts (please, thank you, "You're absolutely right", cancellations, pushback, commits, subagents, lines written), estimated API-price value, top-percent estimate, Antigravity personality (12 archetypes + 4-letter code + trait bars), and a 1080x1920 PNG share card in four colorways.

Slides without data are automatically skipped.

Controls: tap the right side to advance, left side to go back, press and hold to pause. Arrow keys, space, `p` (pause), and `m` (mute) work on desktop. Add `?mute=1` to start muted or `?demo=1` to preview with sample data.

## Privacy

- Strictly read-only on local Antigravity files (`transcript.jsonl`, `conversation_summaries.db`, `history.jsonl`). Nothing leaves the computer.
- The story page displays the first prompt of the year and workspace folder names locally.
- The 1080x1920 share card **never** includes prompt text, workspace/project names, or conversation titles, so it is safe to post publicly.

## Files

- `scripts/wrapped.mjs`: discovers Antigravity data dirs, runs parallel worker scans, merges SQLite/history backfill, computes stats & personality, renders the standalone HTML and JSON.
- `scripts/scan-worker.mjs`: streams `transcript.jsonl` files on worker threads (models, tokens, tools, skills, MCP servers, subagents, swarms, artifacts, languages, genres, receipts, active time).
- `scripts/db-reader.mjs`: reads `conversation_summaries.db` (via `node:sqlite` or `sqlite3` CLI) for workspace names, subagent parent links, and historical backfill.
- `scripts/common.mjs`: shared scoring rules, prompt extraction, genre classifiers, and helpers.
- `assets/template.html`: the self-contained 9:16 story player, Web Audio synth engine, and 1080x1920 canvas share card.
