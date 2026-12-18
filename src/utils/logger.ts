/**
 * Tiny logger so every message looks the same: [time] [level] message
 * Using a helper instead of console.log everywhere makes it easy to
 * switch to a real logger later.
 */
function write(level: 'INFO' | 'WARN' | 'ERROR', message: string, error?: unknown): void {
  const time = new Date().toISOString();
  const line = `[${time}] [${level}] ${message}`;

  if (level === 'ERROR') {
    console.error(line, error ?? '');
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (message: string) => write('INFO', message),
  warn: (message: string) => write('WARN', message),
  error: (message: string, error?: unknown) => write('ERROR', message, error),
};
