#!/usr/bin/env node
// Build a ranked list of unfinished human-started agent sessions.
// Stage 1: filter to human sessions with an outcome that reads unfinished (keyword).
// Stage 2: a cheap model confirms each one and names the next action (cached, resumable).
// Stage 3: write ledger/open-loops.json and ledger/open-loops.html.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = process.env.MINDMAP_ROOT || path.resolve(__dirname, '..');
const GATEWAY = process.env.MAGPIE_GATEWAY_URL || 'http://127.0.0.1:3425/v1/chat/completions';
const MODEL = process.env.MINDMAP_MODEL || 'group/harvest-lane';
const CACHE = path.join(ROOT, 'ledger/confirm-cache.json');
const OPEN = /pending|not (yet )?(applied|executed|done|run|verified|built|started|sent)|incomplete|unresolved|blocked|awaiting|still open|unverified|left (open|for)|next step|to be |deferred|stalled|failed|proposed|requires? (user|approval)|unfinished|in progress/i;
const HERMES_HUMAN = new Set(['discord', 'slack', 'desktop', 'telegram', 'mattermost', 'matrix', 'local']);
const DRY = process.argv.includes('--dry');

function asideHumanIds() {
  const db = path.join(ROOT, 'aside/state-copy.db');
  const out = execFileSync('sqlite3', [db, "select id from sessions where parent_id is null and json_extract(trigger,'$.type')='user';"], { encoding: 'utf8' });
  return new Set(out.split('\n').filter(Boolean));
}

function lastText(sess, role) {
  const m = [...(sess.messages || [])].reverse().find(x => x.role === role && x.text && !x.text.startsWith('[{'));
  return m ? m.text.slice(0, 700) : '';
}

function candidates() {
  const human = asideHumanIds();
  const res = [];
  for (const agent of ['aside', 'hermes', 'claude']) {
    const dir = path.join(ROOT, 'extract/out', agent);
    for (const f of fs.readdirSync(dir)) {
      let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
      if (d.skipped || !d.outcome || !OPEN.test(d.outcome)) continue;
      let sess = null;
      try { sess = JSON.parse(fs.readFileSync(path.join(ROOT, agent, 'sessions', f), 'utf8')); } catch {}
      if (agent === 'aside' && !human.has(d.id)) continue;
      if (agent === 'hermes' && !(sess && HERMES_HUMAN.has(sess.source))) continue;
      res.push({ agent, id: d.id, file: f, title: d.title || '', created_at: d.created_at, n: d.n_messages,
        summary: d.summary, outcome: d.outcome, tags: d.tags || [], source: sess && sess.source,
        lastUser: sess ? lastText(sess, 'user') : '', lastAssistant: sess ? lastText(sess, 'assistant') : '' });
    }
  }
  return res;
}

async function confirm(c, key) {
  const prompt = `A conversation between a person and an AI agent ended. Decide whether work the person cared about was left unfinished.
Title: ${c.title}
Summary: ${c.summary}
Recorded outcome: ${c.outcome}
Last user message: ${c.lastUser.slice(0, 400)}
Last agent message: ${c.lastAssistant.slice(0, 600)}
Answer JSON only: {"open": true|false, "next_action": "<= 15 words, imperative, what must happen to finish", "waiting_on": "user|agent|external|none"}.
open=false if it finished, was abandoned on purpose, or was a quick throwaway check.`;
  const r = await fetch(GATEWAY, { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 200, temperature: 0, messages: [{ role: 'user', content: prompt }] }) });
  const j = await r.json();
  if (j.error || !j.choices) throw new Error('gateway: ' + JSON.stringify(j.error || j).slice(0, 160));
  const txt = j.choices[0].message.content || '';
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('unparsed: ' + txt.slice(0, 120));
  return JSON.parse(m[0]);
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }

function render(rows, stats) {
  const day = s => String(s).slice(0, 10);
  const CUT = '2026-11-01';
  const needs = rows.filter(r => r.waiting_on === 'user' && day(r.created_at) >= CUT);
  const agents = rows.filter(r => r.waiting_on === 'agent' && day(r.created_at) >= CUT);
  const rest = rows.filter(r => !needs.includes(r) && !agents.includes(r));
  const tr = r => `<tr><td class="ag ${r.agent}">${r.agent.toUpperCase()}</td><td class="d">${day(r.created_at)}</td>
<td><div class="t">${esc(r.title)}</div><div class="o">${esc(r.outcome)}</div></td>
<td><div class="na">${esc(r.next_action)}</div></td><td class="id"><code>${esc(r.id)}</code></td></tr>`;
  const sect = (title, note, list, open) => `<details${open ? ' open' : ''}><summary><span class="st">${title}</span> <span class="sc">${list.length}</span> <span class="sn">${note}</span></summary>
<table><tbody>${list.map(tr).join('\n') || '<tr><td colspan="5" class="empty">None.</td></tr>'}</tbody></table></details>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Open loops across agents</title><style>
body{background:#f4f0e6;color:#1c1a15;font:15px/1.45 Lexend,-apple-system,sans-serif;margin:0;padding:24px}
h1{font-size:20px;margin:0 0 4px}.sub{color:#5a554a;font:12px ui-monospace,monospace;margin-bottom:14px}
input{font:inherit;padding:8px 10px;border:1px solid #8a8370;border-radius:4px;width:min(420px,100%);margin-bottom:14px;background:#fffdf7}
input:focus-visible{outline:2px solid #b3541e;outline-offset:1px}
details{border-top:1px solid #1c1a15;padding:10px 0}summary{cursor:pointer;padding:4px 0;list-style:none}
summary::-webkit-details-marker{display:none}summary::before{content:"▸ ";color:#8a8370}details[open]>summary::before{content:"▾ "}
.st{font-weight:600}.sc{font:11px ui-monospace,monospace;background:#1c1a15;color:#f4f0e6;border-radius:9px;padding:1px 7px;margin-left:4px}
.sn{color:#5a554a;font-size:12px;margin-left:6px}
table{border-collapse:collapse;width:100%;margin-top:6px}td{border-bottom:1px solid #d8d2c0;padding:9px 6px;vertical-align:top}
.n,.d,.id{font:12px ui-monospace,monospace;color:#5a554a;white-space:nowrap}
.ag{font:600 11px ui-monospace,monospace;letter-spacing:.06em;white-space:nowrap}
.aside{color:#8a3d12}.hermes{color:#0f5c5c}.claude{color:#4b3a8a}.t{font-weight:600}.o{color:#4a4538;font-size:13px}
.na{font-size:14px}.empty{padding:16px;color:#5a554a}footer{margin-top:18px;font:11px ui-monospace,monospace;color:#5a554a}
@media(max-width:720px){.id,.d{display:none}}</style>
<h1>Open loops across agents</h1>
<div class="sub">${stats.open} open of ${stats.checked} checked · built ${esc(stats.built)} · newest first</div>
<label for="q" class="sub">Filter by word</label><br><input id="q" type="search" placeholder="e.g. immich, gamma, sovin">
${sect('Needs your decision', 'open since 1 Nov', needs, true)}
${sect('Waiting on an agent', 'open since 1 Nov', agents, false)}
${sect('Everything else', 'older, or waiting on something external', rest, false)}
<footer>Human-started sessions only (Aside user trigger, Hermes chat channels, Claude Code). Model check: ${esc(MODEL)}. ${stats.errors} sessions could not be checked and are not listed.</footer>
<script>const q=document.getElementById('q');q.addEventListener('input',()=>{const v=q.value.toLowerCase();for(const tr of document.querySelectorAll('tbody tr'))tr.hidden=v&&!tr.innerText.toLowerCase().includes(v)})</script></html>`;
}

(async () => {
  if (process.argv.includes('--render-only')) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'ledger/open-loops.json'), 'utf8'));
    fs.writeFileSync(path.join(ROOT, 'ledger/open-loops.html'), render(j.rows, j.stats));
    console.log('rendered', j.rows.length); return;
  }
  const c = candidates();
  const by = {}; c.forEach(x => by[x.agent] = (by[x.agent] || 0) + 1);
  console.log('candidates', c.length, JSON.stringify(by));
  if (DRY) return;
  const key = process.env.MAGPIE_GATEWAY_KEY || fs.readFileSync(path.join(ROOT, 'extract/.gateway-key'), 'utf8').trim();
  const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};
  let errors = 0, i = 0;
  const todo = c.filter(x => !cache[x.agent + '/' + x.id]);
  async function worker() {
    while (i < todo.length) {
      const x = todo[i++];
      try { cache[x.agent + '/' + x.id] = await confirm(x, key); }
      catch (e) { errors++; if (errors <= 3) console.error('err', x.id, e.message); }
      if (i % 25 === 0) { fs.writeFileSync(CACHE, JSON.stringify(cache)); console.log('checked', i, '/', todo.length); }
    }
  }
  await Promise.all([1, 2, 3, 4, 5].map(worker));
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  const rows = c.map(x => ({ ...x, ...(cache[x.agent + '/' + x.id] || {}) }))
    .filter(x => x.open === true)
    .map(({ lastUser, lastAssistant, ...r }) => r)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const checked = c.filter(x => cache[x.agent + '/' + x.id]).length;
  const stats = { open: rows.length, checked, errors: c.length - checked, built: new Date().toISOString().slice(0, 16) + 'Z' };
  fs.writeFileSync(path.join(ROOT, 'ledger/open-loops.json'), JSON.stringify({ stats, rows }, null, 1));
  fs.writeFileSync(path.join(ROOT, 'ledger/open-loops.html'), render(rows, stats));
  console.log('DONE', JSON.stringify(stats));
})();
