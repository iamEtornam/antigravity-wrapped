# Antigravity Wrapped

Your year in Google Antigravity, told like Spotify Wrapped. Type `/antigravity-wrapped` in Antigravity (CLI, App 2.0, or IDE), and it turns the history already on your computer into a story: your hours, top model, workspaces, subagents & artifacts, most-played skills, your biggest day, the receipts, and your Antigravity personality — with its own live procedural soundtrack and a share card at the end.

An unofficial fan project inspired by [claude-wrapped](https://github.com/nateherkai/claude-wrapped). Not affiliated with Google or Spotify.

![Antigravity Wrapped slides: cover, hours, top model, receipts, personality, and share card](docs/hero.jpg)

## What you'll get

Up to **23 full-screen animated slides** you tap through like a story, scored by a live Web Audio synthesizer that builds energy as the reveals get bigger. These screenshots use built-in demo data (`?demo=1`), so yours will show your own numbers.

| | | | |
|:---:|:---:|:---:|:---:|
| <img src="docs/cover.jpg" width="180" alt="Cover slide"> | <img src="docs/first-prompt.jpg" width="180" alt="Your first prompt of the year"> | <img src="docs/days.jpg" width="180" alt="Days active as twelve calendars"> | <img src="docs/hours.jpg" width="180" alt="Hours in Antigravity"> |
| Cover | First prompt | Days active | Hours (after a quiz) |
| <img src="docs/top-model.jpg" width="180" alt="Top model reveal"> | <img src="docs/mission.jpg" width="180" alt="Mission Control: CLI vs App, subagents, artifacts"> | <img src="docs/receipts.jpg" width="180" alt="The receipts"> | <img src="docs/personality.jpg" width="180" alt="Antigravity personality"> |
| Top model | Mission control | The receipts | Your personality |

Along the way it also covers your top workspaces, most-played skills, Antigravity's toolbox, use-case genres, top programming languages, your 24-hour Antigravity clock, your biggest day, what your year would have cost at API list prices, and roughly where you stack up.

At the end you get a **1080×1920 share card** in four colorways. It leaves out your prompts, workspace names, and conversation titles, so it's safe to post anywhere.

| | | | |
|:---:|:---:|:---:|:---:|
| <img src="docs/card-1.jpg" width="180" alt="Share card, cobalt"> | <img src="docs/card-2.jpg" width="180" alt="Share card, violet"> | <img src="docs/card-3.jpg" width="180" alt="Share card, obsidian"> | <img src="docs/card-4.jpg" width="180" alt="Share card, coral"> |
| Cobalt | Violet | Obsidian | Coral |

## Install

You need [Google Antigravity](https://antigravity.google) (CLI, App 2.0, or IDE) and Node.js 18 or newer (`node --version`; Node 22.5+ recommended for built-in `node:sqlite`). Zero npm dependencies — nothing to build or `npm install`.

**Easiest:** open Antigravity and paste this:

```text
Install the skill from https://github.com/iamEtornam/antigravity-wrapped into ~/.gemini/config/skills/antigravity-wrapped
```

**Or do it yourself:**

macOS or Linux:

```bash
git clone https://github.com/iamEtornam/antigravity-wrapped ~/.gemini/config/skills/antigravity-wrapped
```

Windows (PowerShell):

```powershell
git clone https://github.com/iamEtornam/antigravity-wrapped "$env:USERPROFILE\.gemini\config\skills\antigravity-wrapped"
```

> Start a new Antigravity session (or restart `agy`) after installing so `/antigravity-wrapped` is registered.

## Run

Start a new Antigravity chat and type:

```text
/antigravity-wrapped
```

Antigravity scans your local history, builds the page, and opens it in your browser. Turn the sound on and tap through. At the end, pick a color theme and save your card.

You can also run it directly from your terminal without opening Antigravity:

```bash
node ~/.gemini/config/skills/antigravity-wrapped/scripts/wrapped.mjs
```

### Options

| Flag | Description |
| :--- | :--- |
| `--year 2025` | Build a Wrapped for an earlier year (defaults to current year) |
| `--name Alex` | Override the first name shown on the cover & share card |
| `--dir <path>` | Scan a custom Antigravity data directory instead of auto-discovering `~/.gemini/antigravity*` |
| `--out <folder>` | Custom output directory (defaults to `~/antigravity-wrapped/`) |
| `--no-open` | Generate the HTML & JSON without opening the browser |

The output is saved to `~/antigravity-wrapped/antigravity-wrapped-<year>.html` (plus a `.json` stats file next to it). It's one self-contained HTML file, so you can reopen it anytime.

### Controls

- **Tap right / `ArrowRight` / `Space` / `Enter`** — Next slide
- **Tap left / `ArrowLeft`** — Previous slide
- **Press & hold / `p`** — Pause / resume
- **`m`** — Mute / unmute soundtrack
- **`?mute=1`** — Start muted
- **`?demo=1`** — Preview with sample demo data

## What data it reads

Antigravity Wrapped automatically scans and deduplicates all local Antigravity surfaces on your machine (strictly read-only):

- **Antigravity App 2.0 & IDE** — `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`
- **Antigravity CLI (`agy`)** — `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`
- **SQLite Conversation Index** — `conversation_summaries.db` (workspace names, subagent parent links, and historical backfill for older sessions)
- **CLI Prompt History** — `history.jsonl`

## Privacy

Everything runs 100% locally on your computer and nothing is uploaded. The interactive story page displays your first prompt of the year and workspace folder names locally. The **1080×1920 share card leaves all of those out**, so it's safe to post publicly.

## License

MIT — see [LICENSE](LICENSE).
