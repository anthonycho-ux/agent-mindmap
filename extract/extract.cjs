#!/usr/bin/env node
// extract.cjs — topic extraction for one normalized session JSON.
// Usage: node extract.cjs <session.json> [--agent aside|hermes|claude] [--out <path>]
// Prints result JSON to stdout. Secrets come from <MINDMAP_ROOT>/extract/.gateway-key or MAGPIE_GATEWAY_KEY env.
// Reads only <MINDMAP_ROOT> inputs; writes nothing unless --out is given.
const ROOT = process.env.MINDMAP_ROOT || require("path").resolve(__dirname, "..");

'use strict';

const fs = require('fs');
const path = require('path');

const GATEWAY = process.env.MAGPIE_GATEWAY_URL || 'http://127.0.0.1:3425/v1/chat/completions';
const MODEL = 'group/harvest-lane';
const MAX_CHARS = 30000; // ~8k tokens input ceiling
const KEY_FILE = ROOT + '/extract/.gateway-key';

function loadKey() {
  if (process.env.MAGPIE_GATEWAY_KEY) return process.env.MAGPIE_GATEWAY_KEY.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; }
}

function normalizeTs(t) {
  if (t == null) return null;
  if (typeof t === 'number' && isFinite(t)) {
    const ms = t > 1e12 ? t : t * 1000; // epoch ms or s
    const d = new Date(ms);
    return isNaN(d) ? null : d.toISOString();
  }
  if (typeof t === 'string') {
    const d = new Date(t);
    return isNaN(d) ? null : d.toISOString();
  }
  return null;
}

function buildTranscript(messages) {
  const lines = messages.map(m => {
    const role = (m.role || 'unknown').toUpperCase();
    const text = String(m.text ?? '');
    return `[${role}] ${text}`;
  });
  let joined = lines.join('\n\n');
  if (joined.length <= MAX_CHARS) return { text: joined, truncated: false };
  // keep head + tail; outcomes usually sit at the end
  const headLen = Math.floor(MAX_CHARS * 0.6);
  const tailLen = MAX_CHARS - headLen - 64;
  const head = joined.slice(0, headLen);
  const tail = joined.slice(joined.length - tailLen);
  return {
    text: head + '\n\n[...TRUNCATED MIDDLE...]\n\n' + tail,
    truncated: true,
  };
}

function extractJson(raw) {
  if (!raw) return null;
  let s = raw.trim();
  // strip code fences
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  const candidate = s.slice(start, end + 1);
  try { return JSON.parse(candidate); } catch { return null; }
}

async function main() {
  const args = process.argv.slice(2);
  const file = args[0];
  if (!file) {
    console.error(JSON.stringify({ error: 'usage: node extract.cjs <session.json> [--agent X] [--out path]' }));
    process.exit(2);
  }
  const agentFlag = (() => { const i = args.indexOf('--agent'); return i >= 0 ? args[i + 1] : null; })();
  const outFlag = (() => { const i = args.indexOf('--out'); return i >= 0 ? args[i + 1] : null; })();

  let session;
  try {
    session = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const err = { file: path.basename(file), error: 'unparseable input: ' + e.message };
    console.log(JSON.stringify(err));
    process.exit(1);
  }

  const agent = session.agent || agentFlag || 'unknown';
  const id = session.id || path.basename(file, '.json');
  const title = session.title || session.project_slug || id;
  const created_at = normalizeTs(session.created_at ?? session.started_at) || null;
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const base = { id, agent, title, created_at, n_messages: messages.length };

  if (messages.length <= 1) {
    const skipped = { ...base, skipped: true, reason: 'too few messages (<=1)' };
    const line = JSON.stringify(skipped);
    if (outFlag) fs.writeFileSync(outFlag, line + '\n');
    console.log(line);
    return;
  }

  const { text: transcript, truncated } = buildTranscript(messages);

  const instruction = [
    'Summarize this conversation in <=40 words, list 3-5 topic tags (lowercase, hyphens),',
    'list key entities (project names, product names, people if any),',
    'state one-line outcome if discernible.',
    'Output JSON: {"summary": string, "tags": string[], "entities": string[], "outcome": string}',
    'Respond with ONLY the JSON object, no markdown, no commentary.',
  ].join(' ');

  const userContent = [
    instruction,
    '',
    `Conversation title: ${title}`,
    `Agent: ${agent}`,
    `Date: ${created_at || 'unknown'}`,
    truncated ? 'Note: transcript middle was truncated for length.' : '',
    '',
    'TRANSCRIPT:',
    transcript,
  ].filter(x => x !== '').join('\n');

  const key = loadKey();
  if (!key) {
    console.log(JSON.stringify({ ...base, error: 'no gateway key: set MAGPIE_GATEWAY_KEY or write ' + KEY_FILE }));
    process.exit(1);
  }

  const body = {
    model: MODEL,
    messages: [
      { role: 'system', content: 'You extract structured topic metadata from conversation transcripts. You output strict JSON only.' },
      { role: 'user', content: userContent },
    ],
    temperature: 0,
    max_tokens: 600,
  };

  let httpStatus = null, apiJson = null, apiError = null;
  try {
    const res = await fetch(GATEWAY, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    httpStatus = res.status;
    apiJson = await res.json().catch(() => null);
    if (!res.ok) apiError = (apiJson && apiJson.error && apiJson.error.message) || ('HTTP ' + res.status);
  } catch (e) {
    apiError = 'fetch failed: ' + e.message;
  }

  const usage = apiJson && apiJson.usage ? {
    prompt_tokens: apiJson.usage.prompt_tokens ?? null,
    completion_tokens: apiJson.usage.completion_tokens ?? null,
    total_tokens: apiJson.usage.total_tokens ?? null,
  } : null;

  if (apiError) {
    const out = { ...base, error: apiError, http_status: httpStatus, input_chars: userContent.length, truncated_input: truncated, usage };
    const line = JSON.stringify(out);
    if (outFlag) fs.writeFileSync(outFlag, line + '\n');
    console.log(line);
    process.exit(1);
  }

  const content = apiJson?.choices?.[0]?.message?.content ?? '';
  const parsed = extractJson(content);

  let out;
  if (!parsed) {
    out = { ...base, error: 'response not parseable as JSON', raw_response_head: String(content).slice(0, 300), input_chars: userContent.length, truncated_input: truncated, usage };
  } else {
    out = {
      ...base,
      summary: typeof parsed.summary === 'string' ? parsed.summary : null,
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
      entities: Array.isArray(parsed.entities) ? parsed.entities : [],
      outcome: typeof parsed.outcome === 'string' ? parsed.outcome : null,
      input_chars: userContent.length,
      truncated_input: truncated,
      usage,
      parse_ok: true,
    };
  }

  const line = JSON.stringify(out);
  if (outFlag) fs.writeFileSync(outFlag, line + '\n');
  console.log(line);
}

main().catch(e => {
  console.error(JSON.stringify({ error: 'fatal: ' + e.message }));
  process.exit(1);
});
