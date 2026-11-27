#!/usr/bin/env node
// Parse Claude Code JSONL transcripts -> normalized JSON per session + index.jsonl
const ROOT = process.env.MINDMAP_ROOT || require("path").resolve(__dirname, "..");
const fs = require('fs');
const path = require('path');

const SRC = path.join(process.env.HOME, '.claude', 'projects');
const OUT = ROOT + '/claude';
const SESSIONS_DIR = path.join(OUT, 'sessions');
const MAX = 4000;

fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'tool_use' && block.name) parts.push(`[tool_use:${block.name}]`);
    else if (block.type === 'tool_result') {
      // keep a short marker only if it has text content; skip noise
      const inner = Array.isArray(block.content)
        ? block.content.filter(c => c && c.type === 'text').map(c => c.text).join(' ')
        : (typeof block.content === 'string' ? block.content : '');
      if (inner && inner.trim()) parts.push(`[tool_result] ${inner.slice(0, 500)}`);
    }
  }
  return parts.join('\n');
}

const files = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.jsonl')) files.push(p);
  }
}
walk(SRC);

const indexLines = [];
const failures = [];
let totalMessages = 0;
let minTs = null, maxTs = null;

for (const file of files.sort()) {
  const rel = path.relative(SRC, file);
  const slug = rel.split(path.sep)[0];
  const fileid = path.basename(file, '.jsonl');
  const id = `${slug}__${fileid}`;
  const outPath = path.join(SESSIONS_DIR, `${id}.json`);

  const messages = [];
  let startedAt = null;
  let parseFail = 0, lines = 0;

  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { failures.push({ file: rel, error: 'read: ' + e.message }); continue; }

  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    lines++;
    let obj;
    try { obj = JSON.parse(line); }
    catch (e) { parseFail++; continue; }

    const t = obj.timestamp;
    if (t) {
      if (!startedAt) startedAt = t;
      if (!minTs || t < minTs) minTs = t;
      if (!maxTs || t > maxTs) maxTs = t;
    }

    const type = obj.type;
    if (type !== 'user' && type !== 'assistant') continue;
    if (obj.isMeta) continue;
    const msg = obj.message;
    if (!msg) continue;
    const role = msg.role || type;
    if (role !== 'user' && role !== 'assistant') continue;

    let text = extractText(msg.content);
    // skip pure command/local-command noise lines
    if (/^<local-command|^<command-name>|^<command-args>|^<command-message>/.test(text.trim()) && !text.includes('\n\n')) {
      // still keep if it has real content after the tag; cheap check: keep anyway unless empty
    }
    text = text.trim();
    if (!text) continue;
    if (text.length > MAX) text = text.slice(0, MAX) + '…[truncated]';

    messages.push({ role, ts: t || null, text });
  }

  if (parseFail > 0) failures.push({ file: rel, error: `${parseFail}/${lines} lines failed JSON.parse` });

  const session = {
    id,
    project_slug: slug,
    started_at: startedAt,
    messages,
  };
  try {
    fs.writeFileSync(outPath, JSON.stringify(session, null, 1));
  } catch (e) {
    failures.push({ file: rel, error: 'write: ' + e.message });
    continue;
  }

  indexLines.push(JSON.stringify({
    id, project: slug, started_at: startedAt,
    n_messages: messages.length, path: outPath,
  }));
  totalMessages += messages.length;
}

fs.writeFileSync(path.join(OUT, 'index.jsonl'), indexLines.join('\n') + '\n');

console.log(JSON.stringify({
  files: files.length,
  sessions: indexLines.length,
  total_messages: totalMessages,
  date_min: minTs,
  date_max: maxTs,
  failures,
}, null, 1));
