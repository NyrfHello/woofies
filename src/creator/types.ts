/** Serializable message key stored with deferred sleep replies (platform-agnostic). */
export interface StoredMessageRef {
  remoteJid: string;
  id: string;
  fromMe: boolean;
  participant?: string;
}

/** Platform-agnostic transport used by proactive creator check-ins. */
export interface CreatorTransport {
  sendText(text: string): Promise<string | void>;
  isConnected?(): boolean;
  hasCreatorRepliedSince(timestampMs: number): Promise<boolean>;
  /**
   * Optional pre-send hook (e.g. WA presence + composing indicator).
   * Must clean up its own session and return `false` if cancelled/errored;
   * returns `true` only when a session was begun and `afterSendProactive()` must run.
   */
  beforeSendProactive?(shouldCancel: () => boolean): Promise<boolean>;
  /** Called in a `finally` block only after `beforeSendProactive()` returned `true`. */
  afterSendProactive?(): void;
}

/** One verified creator DM message handed to the shared DM engine. */
export interface IncomingCreatorMessage<TMessageRef> {
  ref: TMessageRef;
  text: string;
  replyContext?: string;
  storedKey?: StoredMessageRef;
}

/** Platform-specific I/O hooks consumed by `src/creator/dmEngine.ts`. */
export interface CreatorDmAdapter<TMessageRef> {
  conversationKey: string;
  rateLimitKey: string;
  sendText(text: string): Promise<string | void>;
  sendSticker?(sticker: {
    buffer: Buffer;
    isAnimated: boolean;
  }): Promise<string | void>;
  sendTyping(): Promise<void>;
  sendTypingPaused?(): Promise<void>;
  isConnected?(): boolean;
  /** True only when the platform can actually send read receipts (blue ticks) for `[seen]` acks. */
  supportsReadReceipts?(): boolean;
  /** True only while actively opening/reading/typing/sending (not during offline linger). */
  isSessionActive?(): boolean;
  react(ref: TMessageRef, emoji: string): Promise<void>;
  resolveReplyContext?(ref: TMessageRef): Promise<string | undefined>;
  getPreOpenDelayMs?(isUrgent: boolean, isActiveChat: boolean): number;
  getAfterReadPauseMs?(isUrgent: boolean, isActiveChat: boolean): number;
  onBatchOpened?(
    refs: TMessageRef[],
    storedKeys?: StoredMessageRef[]
  ): Promise<void>;
  onReplySent?(): void;
}
