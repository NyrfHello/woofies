/**
 * Tiny logger so every message looks the same: [time] [level] message
 *
 * Privacy: we only log errors and an anonymous "someone used /command"
 * line. We never log subreddit names, post links, usernames, or server IDs.
 */
function timestamp(): string {
  return new Date().toISOString();
}

export const logger = {
  info(message: string): void {
    console.log(`[${timestamp()}] [INFO] ${message}`);
  },

  error(message: string, error?: unknown): void {
    const line = `[${timestamp()}] [ERROR] ${message}`;

    if (error === undefined) {
      console.error(line);
    } else {
      console.error(line, error);
    }
  },

  commandUsed(commandName: string): void {
    console.log(`[${timestamp()}] someone used "/${commandName}"!`);
  },
};
