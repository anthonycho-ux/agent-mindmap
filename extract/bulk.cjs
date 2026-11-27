#!/usr/bin/env node
// bulk.cjs — resumable parallel topic extraction over all normalized sessions.
// Reads <MINDMAP_ROOT>/{aside,hermes,claude}/sessions/*.json
// Writes <MINDMAP_ROOT>/extract/out/<agent>/<id>.json (one line JSON)
// Progress appends to <MINDMAP_ROOT>/extract/progress.log
// Resume: sessions with an existing output file are skipped.
// Concurrency: 5. Usage: node bulk.cjs [--dry-run] [--limit N]
// NOT to be run until validation is approved.
const ROOT = process.env.MINDMAP_ROOT || require("path").resolve(__dirname, "..");

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileP = promisify(execFile);

const NODE = process.execPath;
const EXTRACT = ROOT + '/extract/extract.cjs';
const OUT_ROOT = ROOT + '/extract/out';
const PROGRESS = ROOT + '/extract/progress.log';
const AGENTS = ['aside', 'hermes', 'claude'];
const CONCURRENCY = 5;

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const limitIdx = args.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? parseInt(args[limitIdx + 1], 10) : null;

function log(line) {
  const stamped = `[${new Date().toISOString()}] ${line}\n`;
  fs.appendFileSync(PROGRESS, stamped);
  process.stdout.write(stamped);
}

function safeName(file) {
  return path.basename(file, '.json').replace(/[^A-Za-z0-9._-]/g, '_');
}

function scan() {
  const jobs = [];
  for (const agent of AGENTS) {
    const dir = `${ROOT}/${agent}/sessions`;
    if (!fs.existsSync(dir)) continue;
    fs.mkdirSync(path.join(OUT_ROOT, agent), { recursive: true });
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
      const src = path.join(dir, f);
      const out = path.join(OUT_ROOT, agent, safeName(f) + '.json');
      jobs.push({ agent, src, out, done: fs.existsSync(out) });
    }
  }
  return jobs;
}

async function runOne(job) {
  const t0 = Date.now();
  try {
    const res = await execFileP(NODE, [EXTRACT, job.src, '--agent', job.agent, '--out', job.out], {
      timeout: 110000,
      maxBuffer: 5 * 1024 * 1024,
    });
    let status = 'ok';
    try {
      const parsed = JSON.parse(fs.readFileSync(job.out, 'utf8'));
      if (parsed.skipped) status = 'skipped';
      else if (parsed.error) status = 'error';
      else if (parsed.parse_ok) status = 'ok';
      else status = 'unparsed';
    } catch { status = 'write-missing'; }
    return { job, status, ms: Date.now() - t0 };
  } catch (e) {
    return { job, status: 'error', err: String(e.message).slice(0, 160), ms: Date.now() - t0 };
  }
}

async function main() {
  const jobs = scan();
  let pending = jobs.filter(j => !j.done);
  if (LIMIT) pending = pending.slice(0, LIMIT);
  log(`bulk start: total=${jobs.length} already_done=${jobs.length - (LIMIT ? 0 : 0) - pending.length - (LIMIT ? jobs.filter(j=>!j.done).length - pending.length : 0)} pending=${pending.length} dry_run=${DRY_RUN}`);
  if (DRY_RUN) {
    const byAgent = {};
    for (const j of pending) byAgent[j.agent] = (byAgent[j.agent] || 0) + 1;
    log('dry-run pending by agent: ' + JSON.stringify(byAgent));
    return;
  }

  const counts = { ok: 0, skipped: 0, unparsed: 0, error: 0, 'write-missing': 0 };
  let processed = 0;
  const started = Date.now();

  // simple worker pool
  const queue = pending.slice();
  async function worker() {
    while (queue.length) {
      const job = queue.shift();
      if (!job) return;
      const r = await runOne(job);
      counts[r.status] = (counts[r.status] || 0) + 1;
      processed++;
      if (r.status === 'error') {
        log(`ERROR ${job.agent}/${path.basename(job.src)} :: ${r.err || 'unparsed output'}`);
      }
      if (processed % 25 === 0 || queue.length === 0) {
        const rate = processed / ((Date.now() - started) / 1000);
        const remaining = queue.length;
        const etaMin = rate > 0 ? (remaining / rate / 60).toFixed(1) : '?';
        log(`progress ${processed}/${pending.length} remaining=${remaining} eta_min=${etaMin} counts=${JSON.stringify(counts)}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  log(`bulk complete: processed=${processed} counts=${JSON.stringify(counts)} elapsed_min=${((Date.now() - started) / 60000).toFixed(1)}`);
}

main().catch(e => {
  log('fatal: ' + e.message);
  process.exit(1);
});
