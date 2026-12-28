import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { logger } from '../utils/logger.js';

/** One saved message in the creator's persistent DM memory. */
export interface MemoryMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface CreatorMemoryOptions {
  databasePath: string;
  creatorId: string;
  maxBytes: number;
}

const SCHEMA_VERSION = '1';
const MIN_KEEP_MESSAGES = 20;
const STOPWORDS = new Set([
  'the', 'and', 'you', 'that', 'this', 'with', 'have', 'what', 'your', 'are',
  'was', 'were', 'for', 'not', 'but', 'can', 'will', 'just', 'from', 'they',
  'them', 'then', 'than', 'there', 'here', 'about', 'into', 'out', 'off',
  'yang', 'dan', 'aku', 'kamu', 'ini', 'itu', 'ada', 'apa', 'gak', 'nggak',
  'ga', 'di', 'ke', 'dari', 'untuk', 'dengan', 'saya', 'kita', 'kami',
  'nya', 'juga', 'sudah', 'belum', 'bisa', 'akan', 'tidak', 'bukan',
]);

/** Converts a SQLite row into a typed memory message. */
function toMessage(row: Record<string, unknown>): MemoryMessage {
  return {
    id: Number(row.id),
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: String(row.content ?? ''),
    createdAt: Number(row.created_at),
  };
}

/** Builds a safe FTS5 query from plain text keywords. */
function buildSearchMatch(value: string): string | null {
  const cleaned = value.replace(/\[(?:link|mention) removed\]/gi, ' ');
  const tokens = cleaned.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const keywords: string[] = [];

  for (const token of tokens) {
    if (token.length < 2 || STOPWORDS.has(token)) {
      continue;
    }

    if (!keywords.includes(token)) {
      keywords.push(token);
    }

    if (keywords.length >= 8) {
      break;
    }
  }

  if (keywords.length === 0) {
    return null;
  }

  return keywords
    .map((keyword) => `"${keyword.replace(/"/g, '""')}"`)
    .join(' OR ');
}

/**
 * SQLite store for the creator's 1:1 DM memory.
 *
 * Only sanitized chat text and timestamps are written here. The file is
 * local, gitignored, and never sent to the provider as a whole.
 */
export class CreatorMemoryStore {
  private readonly databasePath: string;
  private readonly creatorHash: string;
  private readonly maxBytes: number;
  private readonly db: DatabaseSync;

  constructor(options: CreatorMemoryOptions) {
    this.databasePath = options.databasePath;
    this.maxBytes = Math.max(1, options.maxBytes);
    this.creatorHash = crypto
      .createHash('sha256')
      .update(`woofies-creator:${options.creatorId}`)
      .digest('hex');

    if (this.databasePath !== ':memory:') {
      const directory = path.dirname(this.databasePath);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(directory, 0o700);
      } catch {
        // Ignore filesystems that do not support chmod.
      }
    }

    this.db = new DatabaseSync(this.databasePath);

    try {
      this.initialize();
    } catch (error) {
      try {
        this.db.close();
      } catch {
        // Ignore close errors while handling a failed setup.
      }
      throw error;
    }
  }

  /** Creates tables and checks that this database belongs to the same creator. */
  private initialize(): void {
    this.db.exec(`
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        content,
        content='messages',
        content_rowid='id',
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content)
        VALUES ('delete', old.id, old.content);
      END;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    this.setMetaIfMissing('schema_version', SCHEMA_VERSION);

    const savedHash = this.getMeta('creator_hash');
    if (savedHash && savedHash !== this.creatorHash) {
      throw new Error('Creator memory belongs to a different creator');
    }
    if (!savedHash) {
      this.setMeta('creator_hash', this.creatorHash);
    }

    this.setMetaIfMissing('summary', '');
    this.setMetaIfMissing('summarized_through_id', '0');
    this.setMetaIfMissing('history_cutoff_at', '0');
    this.setFilePermissions();
  }

  /** Restricts the database files to the bot account. */
  private setFilePermissions(): void {
    if (this.databasePath === ':memory:') {
      return;
    }

    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.chmodSync(this.databasePath + suffix, 0o600);
      } catch {
        // The WAL/SHM files may not exist yet.
      }
    }
  }

  private getMeta(key: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM meta WHERE key = ?')
      .get(key);
    return typeof row?.value === 'string' ? row.value : null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  private setMetaIfMissing(key: string, value: string): void {
    if (this.getMeta(key) === null) {
      this.setMeta(key, value);
    }
  }

  private withTransaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors.
      }
      throw error;
    }
  }

  /** Returns the newest messages in chronological order, optionally after a cutoff timestamp. */
  getRecent(limit: number, afterTimestamp = 0): MemoryMessage[] {
    const safeLimit = Math.max(0, Math.floor(limit));
    if (safeLimit === 0) {
      return [];
    }

    const safeCutoff =
      Number.isFinite(afterTimestamp) && afterTimestamp > 0
        ? Math.floor(afterTimestamp)
        : 0;
    const rows =
      safeCutoff > 0
        ? this.db
            .prepare(
              `SELECT id, role, content, created_at
               FROM messages
               WHERE created_at > ?
               ORDER BY id DESC
               LIMIT ?`
            )
            .all(safeCutoff, safeLimit)
        : this.db
            .prepare(
              `SELECT id, role, content, created_at
               FROM messages
               ORDER BY id DESC
               LIMIT ?`
            )
            .all(safeLimit);

    return rows.map(toMessage).reverse();
  }

  /** Searches older messages by keyword using the FTS5 index, optionally hiding old assistant replies before cutoff. */
  search(
    query: string,
    limit: number,
    assistantCutoffAt = 0
  ): MemoryMessage[] {
    const match = buildSearchMatch(query);
    if (!match) {
      return [];
    }

    const safeLimit = Math.min(Math.max(Math.floor(limit), 1), 50);
    const safeCutoff =
      Number.isFinite(assistantCutoffAt) && assistantCutoffAt > 0
        ? Math.floor(assistantCutoffAt)
        : 0;
    const rows =
      safeCutoff > 0
        ? this.db
            .prepare(
              `SELECT m.id, m.role, m.content, m.created_at
               FROM messages_fts
               JOIN messages m ON m.id = messages_fts.rowid
               WHERE messages_fts MATCH ?
                 AND (m.role = 'user' OR m.created_at > ?)
               ORDER BY bm25(messages_fts)
               LIMIT ?`
            )
            .all(match, safeCutoff, safeLimit)
        : this.db
            .prepare(
              `SELECT m.id, m.role, m.content, m.created_at
               FROM messages_fts
               JOIN messages m ON m.id = messages_fts.rowid
               WHERE messages_fts MATCH ?
               ORDER BY bm25(messages_fts)
               LIMIT ?`
            )
            .all(match, safeLimit);

    return rows.map(toMessage);
  }

  getSummary(): string {
    return this.getMeta('summary') ?? '';
  }

  getHistoryCutoffAt(): number {
    const parsed = Number.parseInt(
      this.getMeta('history_cutoff_at') ?? '',
      10
    );
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  /** Persists a non-destructive cutoff timestamp without deleting archived messages or summary. */
  setHistoryCutoffAt(timestamp: number): void {
    const safeCutoff =
      Number.isFinite(timestamp) && timestamp > 0 ? Math.floor(timestamp) : 0;
    this.withTransaction(() => {
      this.setMeta('history_cutoff_at', String(safeCutoff));
    });
  }

  getMessageCount(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM messages')
      .get();
    const count = Number(row?.count ?? 0);
    return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
  }

  getSummarizedThroughId(): number {
    const parsed = Number.parseInt(
      this.getMeta('summarized_through_id') ?? '',
      10
    );
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  /** Returns messages newer than the last summarized id, oldest first. */
  getMessagesAfter(id: number, limit: number): MemoryMessage[] {
    const safeLimit = Math.max(1, Math.floor(limit));
    const rows = this.db
      .prepare(
        `SELECT id, role, content, created_at
         FROM messages
         WHERE id > ?
         ORDER BY id ASC
         LIMIT ?`
      )
      .all(id, safeLimit);

    return rows.map(toMessage);
  }

  /** Saves one complete exchange after a successful AI reply. */
  appendTurn(userText: string, assistantText: string): void {
    const now = Date.now();

    this.withTransaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO messages (role, content, created_at)
         VALUES (?, ?, ?)`
      );
      insert.run('user', userText, now);
      insert.run('assistant', assistantText, now);
    });

    this.setFilePermissions();
  }

  /** Saves one proactive assistant message in the creator's memory. */
  appendAssistant(content: string): void {
    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (role, content, created_at)
           VALUES ('assistant', ?, ?)`
        )
        .run(content, Date.now());
    });

    this.setFilePermissions();
  }

  saveSummary(summary: string, throughId: number): void {
    if (!summary.trim()) {
      throw new Error('Refusing to overwrite rolling summary with empty text');
    }
    this.withTransaction(() => {
      this.setMeta('summary', summary);
      this.setMeta('summarized_through_id', String(throughId));
    });
  }

  private getTotalSize(): number {
    if (this.databasePath === ':memory:') {
      return 0;
    }

    let total = 0;
    for (const suffix of ['', '-wal']) {
      try {
        total += fs.statSync(this.databasePath + suffix).size;
      } catch {
        // Missing optional files count as zero.
      }
    }
    return total;
  }

  /**
   * Keeps the database under the configured size by deleting the oldest
   * messages. Recent messages are always kept so chat still works.
   */
  enforceCap(): void {
    if (this.databasePath === ':memory:') {
      return;
    }

    let total = this.getTotalSize();
    if (total <= this.maxBytes) {
      return;
    }

    const checkpoint = this.db
      .prepare('PRAGMA wal_checkpoint(TRUNCATE)')
      .get() as { busy?: number } | undefined;
    if (checkpoint && Number(checkpoint.busy ?? 0) !== 0) {
      logger.error(
        'Creator memory WAL checkpoint busy; deferring cap eviction to protect history'
      );
      return;
    }
    total = this.getTotalSize();
    if (total <= this.maxBytes) {
      return;
    }

    const countRow = this.db
      .prepare('SELECT COUNT(*) AS count FROM messages')
      .get();
    const messageCount = Number(countRow?.count ?? 0);
    if (!Number.isFinite(messageCount) || messageCount <= MIN_KEEP_MESSAGES) {
      return;
    }

    const averageBytes = Math.max(total / messageCount, 1);
    const targetBytes = Math.floor(this.maxBytes * 0.9);
    const deleteCount = Math.min(
      messageCount - MIN_KEEP_MESSAGES,
      Math.max(Math.ceil((total - targetBytes) / averageBytes), 100)
    );
    const summarizedThroughId = this.getSummarizedThroughId();

    const deleteSummarized = this.db.prepare(
      `DELETE FROM messages
       WHERE id IN (
         SELECT id FROM messages WHERE id <= ? ORDER BY id ASC LIMIT ?
       )`
    );
    const deleteOldest = this.db.prepare(
      `DELETE FROM messages
       WHERE id IN (
         SELECT id FROM messages ORDER BY id ASC LIMIT ?
       )`
    );

    let remaining = deleteCount;
    let deleted = 0;
    this.withTransaction(() => {
      if (summarizedThroughId > 0) {
        while (remaining > 0) {
          const batch = Math.min(remaining, 2000);
          const result = deleteSummarized.run(summarizedThroughId, batch);
          const changes = Number(result.changes ?? 0);
          deleted += changes;
          remaining -= changes;
          if (changes < batch) break;
        }
      }

      if (remaining > 0) {
        logger.error(
          'Creator memory cap exceeded before summarization caught up; evicting oldest unsummarized messages'
        );
        while (remaining > 0) {
          const batch = Math.min(remaining, 2000);
          const result = deleteOldest.run(batch);
          const changes = Number(result.changes ?? 0);
          deleted += changes;
          remaining -= changes;
          if (changes < batch) break;
        }
      }
    });

    if (deleted > 0) {
      this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES('optimize');");
      this.db.exec('PRAGMA incremental_vacuum;');
      const cp = this.db
        .prepare('PRAGMA wal_checkpoint(TRUNCATE)')
        .get() as { busy?: number } | undefined;
      if (cp && Number(cp.busy ?? 0) !== 0) {
        logger.error('Creator memory WAL checkpoint busy after delete; skipping extra eviction');
        return;
      }
    }

    // The estimate can be slightly low because of FTS/index overhead.
    total = this.getTotalSize();
    if (total > this.maxBytes) {
      const afterRow = this.db
        .prepare('SELECT COUNT(*) AS count FROM messages')
        .get();
      const afterCount = Number(afterRow?.count ?? 0);
      let extra = Math.min(
        Math.max(afterCount - MIN_KEEP_MESSAGES, 0),
        Math.max(
          Math.ceil((total - targetBytes) / Math.max(averageBytes, 1)),
          100
        )
      );

      if (extra > 0) {
        this.withTransaction(() => {
          if (summarizedThroughId > 0) {
            const result = deleteSummarized.run(summarizedThroughId, extra);
            extra -= Number(result.changes ?? 0);
          }
          if (extra > 0) {
            logger.error(
              'Creator memory cap still exceeded; evicting extra unsummarized messages'
            );
            deleteOldest.run(extra);
          }
        });
        this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES('optimize');");
        this.db.exec('PRAGMA incremental_vacuum;');
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
    }
  }

  close(): void {
    try {
      if (this.databasePath !== ':memory:') {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
    } catch {
      // Closing should still be attempted.
    }
    this.db.close();
  }
}
