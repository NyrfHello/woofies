import { config } from '../config.js';
import type { ChatMessage } from './provider.js';

interface Conversation {
  messages: ChatMessage[];
  lastUsed: number;
}

/** Conversation history lives in RAM only. It is never written to disk. */
const conversations = new Map<string, Conversation>();

/** A conversation is forgotten after this much inactivity. */
const CONVERSATION_TTL_MS = 30 * 60 * 1000;

/** Removes old conversations so the map cannot grow forever. */
function pruneExpired(now: number): void {
  for (const [key, conversation] of conversations) {
    if (now - conversation.lastUsed > CONVERSATION_TTL_MS) {
      conversations.delete(key);
    }
  }
}

/** Returns the recent messages for one conversation. */
export function getConversationHistory(key: string): ChatMessage[] {
  const now = Date.now();
  pruneExpired(now);

  const conversation = conversations.get(key);

  if (!conversation) {
    return [];
  }

  conversation.lastUsed = now;

  const limit = Math.max(0, config.ai.maxHistory);

  if (limit === 0) {
    return [];
  }

  return conversation.messages.slice(-limit);
}

/** Saves one user message and one assistant reply. */
export function rememberConversationTurn(
  key: string,
  userText: string,
  assistantText: string
): void {
  const now = Date.now();
  pruneExpired(now);

  const conversation = conversations.get(key) ?? {
    messages: [],
    lastUsed: now,
  };

  conversation.messages.push(
    { role: 'user', content: userText },
    { role: 'assistant', content: assistantText }
  );

  const limit = Math.max(0, config.ai.maxHistory);

  if (limit === 0) {
    conversation.messages = [];
  } else if (conversation.messages.length > limit) {
    conversation.messages = conversation.messages.slice(-limit);
  }

  conversation.lastUsed = now;
  conversations.set(key, conversation);
}

/** Clears one conversation. Useful for a future /chat reset command. */
export function clearConversation(key: string): void {
  conversations.delete(key);
}
