'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const srcPath = process.env.WOOFIES_DB_PATH || '/srv/bot/data/creator-memory/memory.db';
if (!fs.existsSync(srcPath)) {
  process.stderr.write(`backup-sqlite: ${srcPath} not found; skipping.\n`);
  process.exit(3);
}

// mkdtempSync creates a 0700 directory so creator DM data is never world-readable in /tmp.
const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'woofies-snap-'));
const snapPath = path.join(snapDir, 'memory.db');
const escapedSnap = snapPath.replace(/'/g, "''");

let src = null;
let snap = null;

function cleanup() {
  try {
    fs.rmSync(snapDir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

function fail(err) {
  try { if (src) src.close(); } catch {}
  try { if (snap) snap.close(); } catch {}
  cleanup();
  console.error(err);
  process.exit(1);
}

try {
  src = new DatabaseSync(srcPath, { readOnly: true });
  src.exec('PRAGMA busy_timeout = 5000;');
  src.exec(`VACUUM INTO '${escapedSnap}'`);
  src.close();
  src = null;

  snap = new DatabaseSync(snapPath, { readOnly: true });
  const row = snap.prepare('PRAGMA integrity_check').get();
  snap.close();
  snap = null;

  if (!row || row.integrity_check !== 'ok') {
    throw new Error(`integrity_check failed: ${JSON.stringify(row)}`);
  }

  const rs = fs.createReadStream(snapPath);
  rs.on('error', fail);
  process.stdout.on('error', fail);
  rs.on('end', cleanup);
  rs.pipe(process.stdout, { end: false });
} catch (err) {
  fail(err);
}
