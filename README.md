# agent-mindmap

Tools for turning AI agent conversation history into a searchable, navigable map.

The goal: find unfinished work across several agents (browser agent, server agent, terminal coding agent) without opening each agent's own session list.

## Pipeline

1. **Harvest.** Normalize each agent's transcripts into one JSON file per session:
   `{ id, agent, title, created_at, messages: [{ role, ts, text }] }`
   - `claude/parse.cjs` reads Claude Code `~/.claude/projects/*/*.jsonl`.
   - `hermes/assemble.cjs` assembles sessions from a raw `messages.jsonl` + `sessions.jsonl` export.
2. **Extract.** `extract/extract.cjs` sends one session to an OpenAI-compatible endpoint and returns `{ summary, tags, entities, outcome }`.
3. **Bulk.** `extract/bulk.cjs` runs extraction over every session, 5 at a time, and resumes by skipping sessions that already have output.

The `outcome` field is the point: it records whether a session ended resolved or left something open.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `MINDMAP_ROOT` | repo root | Where `<agent>/sessions/` and `extract/out/` live |
| `MAGPIE_GATEWAY_URL` | `http://127.0.0.1:3425/v1/chat/completions` | OpenAI-compatible chat endpoint |
| `MAGPIE_GATEWAY_KEY` | none | Bearer key; or put it in `extract/.gateway-key` |

```sh
export MINDMAP_ROOT=$PWD
node extract/bulk.cjs            # runs everything pending
```

## Data stays out of this repo

`.gitignore` is an allowlist. Session transcripts, extraction output, logs, renders, and keys are never committed. Only the scripts and this README are public.

## Status

Harvest and extraction work. The map view (Part 2) is not built yet.

## What it found

4,401 conversations across three agents, extracted in 64 minutes.
