import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../utils/atomicWrite.js';
import { logger } from '../utils/logger.js';
import { normalizeWaPhone } from './env.js';

export { normalizeWaPhone };

const MAX_EPHEMERAL_SECONDS = 7_776_000; // 90 days
const VALID_LID_JID_PATTERN = /^[0-9a-z._-]+@lid$/i;

function isValidLidJid(jid: string): boolean {
  return VALID_LID_JID_PATTERN.test(jid);
}

export function toPnJid(phoneDigits: string): string {
  return `${phoneDigits}@s.whatsapp.net`;
}

/** Strips any multi-device suffix (e.g. `:12`) before `@` on both PN and LID JIDs. */
export function stripDeviceSuffix(jid: string | null | undefined): string {
  if (!jid) return '';
  const trimmed = jid.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex === -1) return trimmed;
  const userPart = trimmed.slice(0, atIndex);
  const domainPart = trimmed.slice(atIndex);
  const colonIndex = userPart.indexOf(':');
  const cleanUser = colonIndex === -1 ? userPart : userPart.slice(0, colonIndex);
  return `${cleanUser}${domainPart}`.toLowerCase();
}

/** True for groups, broadcasts, newsletters, status, and empty JIDs. `@lid` returns false. */
export function isIgnoredWaJid(jid: string | null | undefined): boolean {
  const clean = stripDeviceSuffix(jid);
  if (!clean) return true;
  if (clean === 'status@broadcast') return true;
  return (
    clean.endsWith('@g.us') ||
    clean.endsWith('@broadcast') ||
    clean.endsWith('@newsletter') ||
    clean.endsWith('@call')
  );
}

interface LidMappingFile {
  creatorPnJid: string;
  knownLid: string | null;
  ephemeralExpiration: number;
}

const DEFAULT_MAPPING_FILE = path.resolve(
  process.cwd(),
  'data',
  'wa-creator-lid.json'
);

/**
 * Resolves and persists the single allowed creator 1:1 WhatsApp chat across
 * Baileys v7 `@s.whatsapp.net` (PN) and `@lid` (LID) identities.
 */
export class WaCreatorIdentityResolver {
  private readonly creatorPnJid: string;
  private readonly mappingFilePath: string;
  private knownLid: string | null = null;
  private ephemeralExpiration = 0;

  constructor(creatorPhone: string, mappingFilePath = DEFAULT_MAPPING_FILE) {
    const digits = normalizeWaPhone(creatorPhone);
    if (!digits) {
      throw new Error(
        'Invalid WA_CREATOR_PHONE: cannot initialize WaCreatorIdentityResolver without a creator phone.'
      );
    }
    this.creatorPnJid = toPnJid(digits);
    this.mappingFilePath = mappingFilePath;
    this.load();
  }

  private load(): void {
    try {
      const raw = fs.readFileSync(this.mappingFilePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      const data = parsed as Record<string, unknown>;
      // Anchor persisted LID/ephemeral state to the configured creator phone.
      if (
        typeof data.creatorPnJid !== 'string' ||
        stripDeviceSuffix(data.creatorPnJid) !== this.creatorPnJid
      ) {
        logger.info(
          'Configured creator phone changed; discarding stale WhatsApp LID mapping'
        );
        return;
      }
      if (typeof data.knownLid === 'string') {
        const cleanLid = stripDeviceSuffix(data.knownLid);
        if (isValidLidJid(cleanLid)) {
          this.knownLid = cleanLid;
        }
      }
      if (
        typeof data.ephemeralExpiration === 'number' &&
        Number.isInteger(data.ephemeralExpiration) &&
        data.ephemeralExpiration >= 0 &&
        data.ephemeralExpiration <= MAX_EPHEMERAL_SECONDS
      ) {
        this.ephemeralExpiration = data.ephemeralExpiration;
      }
    } catch {
      // Missing or corrupt cache starts clean.
    }
  }

  private save(): void {
    const payload: LidMappingFile = {
      creatorPnJid: this.creatorPnJid,
      knownLid: this.knownLid,
      ephemeralExpiration: this.ephemeralExpiration,
    };
    try {
      writeFileAtomic(this.mappingFilePath, `${JSON.stringify(payload, null, 2)}\n`, {
        mode: 0o600,
      });
    } catch {
      logger.error('Could not save WhatsApp creator mapping');
    }
  }

  getCreatorPnJid(): string {
    return this.creatorPnJid;
  }

  getKnownLid(): string | null {
    return this.knownLid;
  }

  getPreferredSendJid(): string {
    return this.knownLid ?? this.creatorPnJid;
  }

  getEphemeralExpiration(): number {
    return this.ephemeralExpiration;
  }

  setEphemeralExpiration(seconds: number): void {
    const normalized =
      Number.isInteger(seconds) && seconds >= 0 && seconds <= MAX_EPHEMERAL_SECONDS
        ? seconds
        : 0;
    if (normalized === this.ephemeralExpiration) return;
    this.ephemeralExpiration = normalized;
    this.save();
  }

  /** Persists `lid` <-> `pnJid` only if `pnJid` matches the configured creator. Returns true if newly learned/changed. */
  recordMapping(lid: string, pnJid: string): boolean {
    const cleanLid = stripDeviceSuffix(lid);
    const cleanPn = stripDeviceSuffix(pnJid);
    if (!isValidLidJid(cleanLid) || cleanPn !== this.creatorPnJid) {
      return false;
    }
    if (this.knownLid === cleanLid) {
      return false;
    }
    this.knownLid = cleanLid;
    this.save();
    return true;
  }

  /**
   * True only when the JID matches the configured creator (via PN, cached LID,
   * `remoteJidAlt` forward/reverse pairing, or optional `lidLookup`).
   */
  async isCreatorChat(
    remoteJid: string | null | undefined,
    remoteJidAlt?: string | null,
    lidLookup?: (lid: string) => Promise<string | null | undefined>
  ): Promise<boolean> {
    if (isIgnoredWaJid(remoteJid)) {
      return false;
    }

    const cleanJid = stripDeviceSuffix(remoteJid);
    const cleanAlt = stripDeviceSuffix(remoteJidAlt);

    if (cleanJid === this.creatorPnJid) {
      if (isValidLidJid(cleanAlt)) {
        this.recordMapping(cleanAlt, cleanJid);
      }
      return true;
    }

    if (isValidLidJid(cleanJid)) {
      if (cleanAlt === this.creatorPnJid) {
        this.recordMapping(cleanJid, cleanAlt);
        return true;
      }
      if (this.knownLid && cleanJid === this.knownLid) {
        return true;
      }
      if (lidLookup) {
        try {
          const lookedUp = stripDeviceSuffix(await lidLookup(cleanJid));
          if (lookedUp === this.creatorPnJid) {
            this.recordMapping(cleanJid, lookedUp);
            return true;
          }
        } catch {
          // Lookup failure falls through safely to false.
        }
      }
    }

    return false;
  }
}
