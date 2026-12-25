import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dryRun = process.argv.includes('--dry-run');
const dbPath = path.join(process.cwd(), 'data', 'creator-memory', 'memory.db');

function printDryRun(): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const getMeta = (key: string): string => {
      const row = db
        .prepare('SELECT value FROM meta WHERE key = ?')
        .get(key);
      return typeof row?.value === 'string' ? row.value : '';
    };
    const msgCount = Number(
      db.prepare('SELECT COUNT(*) AS count FROM messages').get()?.count ?? 0
    );
    const throughId = Number.parseInt(getMeta('summarized_through_id'), 10) || 0;
    const unsummarized = Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM messages WHERE id > ?')
        .get(throughId)?.count ?? 0
    );
    const cutoffAt = Number.parseInt(getMeta('history_cutoff_at'), 10) || 0;
    const summaryLen = getMeta('summary').length;

    console.log('Creator memory dry run (no changes made):');
    console.log(`- Archived messages: ${msgCount}`);
    console.log(`- Unsummarized messages: ${unsummarized}`);
    console.log(`- Rolling summary length: ${summaryLen} chars`);
    console.log(
      `- Current historyCutoffAt: ${cutoffAt > 0 ? `${cutoffAt} (${new Date(cutoffAt).toISOString()})` : '0 (unset)'}`
    );
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  if (dryRun) {
    printDryRun();
    return;
  }

  const { bumpCreatorHistoryCutoff, closeCreatorMemory } = await import(
    '../src/ai/creatorChat.js'
  );

  try {
    const result = await bumpCreatorHistoryCutoff();
    console.log('Updated historyCutoffAt (no messages deleted):');
    console.log(`- cutoffAt: ${result.cutoffAt} (${new Date(result.cutoffAt).toISOString()})`);
    console.log(`- summarizedCount: ${result.summarizedCount}`);
    console.log(`- summaryLength: ${result.summaryLength} chars`);
  } finally {
    closeCreatorMemory();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Failed to bump historyCutoffAt');
  process.exit(1);
});
