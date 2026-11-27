const ROOT = process.env.MINDMAP_ROOT || require("path").resolve(__dirname, "..");
const fs = require('fs');
const path = require('path');

const RAW = ROOT + '/hermes/raw';
const OUT = ROOT + '/hermes/sessions';
const IDX = ROOT + '/hermes/index.jsonl';

const sessions = new Map();
for (const line of fs.readFileSync(path.join(RAW, 'sessions.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const s = JSON.parse(line);
  sessions.set(s.id, s);
}

// group messages by session
const bySession = new Map();
let nLines = 0;
for (const line of fs.readFileSync(path.join(RAW, 'messages.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  nLines++;
  const m = JSON.parse(line);
  if (!bySession.has(m.s)) bySession.set(m.s, []);
  bySession.get(m.s).push(m);
}
console.log('message lines:', nLines, 'sessions with messages:', bySession.size);

function toolCallNames(tc) {
  if (!tc) return '';
  try {
    const arr = JSON.parse(tc);
    const names = [];
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (o.function && o.function.name) names.push(o.function.name);
      if (o.name && (o.type === 'function' || o.function)) names.push(o.name);
      for (const v of Object.values(o)) if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v);
    };
    walk(arr);
    return names.length ? '[tool_calls: ' + [...new Set(names)].join(', ') + ']' : '';
  } catch { return '[tool_calls]'; }
}

const indexLines = [];
let totalMsgs = 0;
const iso = (t) => new Date(t * 1000).toISOString();

for (const [sid, msgs] of bySession) {
  const meta = sessions.get(sid) || {};
  const messages = msgs.map(m => {
    let text = m.x || '';
    if (!text && m.r === 'assistant' && m.tc) text = toolCallNames(m.tc);
    if (!text && m.r === 'tool') text = m.x || '';
    return { role: m.r, ts: iso(m.t), text: text.slice(0, 4000) };
  });
  const doc = {
    id: sid,
    agent: 'hermes',
    title: meta.title || sid,
    created_at: meta.created_at ? iso(meta.created_at) : null,
    source: meta.source || null,
    messages
  };
  const fp = path.join(OUT, sid + '.json');
  fs.writeFileSync(fp, JSON.stringify(doc));
  totalMsgs += messages.length;
  indexLines.push(JSON.stringify({
    id: sid,
    title: doc.title,
    created_at: doc.created_at,
    n_messages: messages.length,
    path: fp
  }));
}

fs.writeFileSync(IDX, indexLines.join('\n') + '\n');
console.log('wrote', bySession.size, 'session files,', totalMsgs, 'messages,', indexLines.length, 'index rows');
