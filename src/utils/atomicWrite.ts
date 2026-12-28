import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface WriteFileAtomicOptions {
  /** Optional POSIX file mode enforced directly on the temp file (e.g. 0o600). */
  mode?: number;
}

/**
 * Atomically writes UTF-8 text to disk (temp file, fsync, rename, dir fsync)
 * so a crash or power loss cannot leave the target file truncated.
 */
export function writeFileAtomic(
  filePath: string,
  content: string,
  options: WriteFileAtomicOptions = {}
): void {
  const directory = path.dirname(filePath);
  fs.mkdirSync(directory, { recursive: true });

  const suffix = crypto.randomBytes(6).toString('hex');
  const tempPath = `${filePath}.${process.pid}.${suffix}.tmp`;
  let fd: number | null = null;

  try {
    fd =
      options.mode !== undefined
        ? fs.openSync(tempPath, 'wx', options.mode)
        : fs.openSync(tempPath, 'wx');
    if (options.mode !== undefined) {
      fs.fchmodSync(fd, options.mode);
    }
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    fs.renameSync(tempPath, filePath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure while cleaning up.
      }
    }
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // Temp file may not have been created or may already be renamed.
    }
    throw error;
  }

  let dirFd: number | null = null;
  try {
    dirFd = fs.openSync(directory, 'r');
    fs.fsyncSync(dirFd);
  } catch {
    // Some filesystems do not support fsync on directories.
  } finally {
    if (dirFd !== null) {
      try {
        fs.closeSync(dirFd);
      } catch {
        // Ignore close failure.
      }
    }
  }
}
