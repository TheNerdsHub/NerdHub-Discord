import { setTimeout as delay } from 'node:timers/promises';
import { apiFetch } from '../lib/api.js';
import type { Message } from 'discord.js';
import type { QuoteConfig, QuoteParseResult } from '../types.js';
import { logger } from '../utils/logger.js';

const monitoringCache = new Map<string, { expiresAt: number; config: Promise<QuoteConfig | null> }>();
const configTtlMs = 60_000;

export function invalidateQuoteMonitoringConfig(guildId: string): void {
  monitoringCache.delete(guildId);
}

async function fetchQuoteMonitoringConfig(guildId: string): Promise<QuoteConfig | null> {
  const response = await requestWithRetry(`/api/QuoteCategories/guild/${guildId}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Quote configuration returned ${response.status}`);
  const config = await response.json() as {
    categoryId: string;
    categoryName: string;
    channelType?: QuoteConfig['type'] | null;
  };
  return {
    type: config.channelType ?? (config.categoryName.startsWith('#') ? 'single' : 'category'),
    id: config.categoryId,
    name: config.categoryName,
  };
}

function loadQuoteMonitoringConfig(guildId: string): Promise<QuoteConfig | null> {
  const cached = monitoringCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.config;
  const config = fetchQuoteMonitoringConfig(guildId).catch((error: unknown) => {
    if (monitoringCache.get(guildId)?.config === config) monitoringCache.delete(guildId);
    throw error;
  });
  monitoringCache.set(guildId, { expiresAt: Date.now() + configTtlMs, config });
  return config;
}

function shouldMonitorMessage(message: Message, config: QuoteConfig | null): boolean {
  if (!config || message.author.bot) {
    return false;
  }

  if (config.type === 'single') {
    return message.channelId === config.id;
  }

  if (!message.channel.isTextBased() || message.channel.isDMBased()) {
    return false;
  }

  return message.channel.parent?.id === config.id && message.channel.type === 0;
}

function parseQuote(content: string): QuoteParseResult | null {
  const trimmed = content.trim();

  const singleQuoteMatch = /^"(.+)"\s*-\s*(.+)$/.exec(trimmed);
  const quoteText = singleQuoteMatch?.[1]?.trim();
  const person = singleQuoteMatch?.[2]?.trim();
  if (quoteText && person) {
    return {
      quoteText,
      quotedPersons: [person],
    };
  }

  const lines = trimmed.split('\n').filter((l) => l.trim());
  if (lines.length > 1) {
    const quotedPersons: string[] = [];
    const quoteParts: string[] = [];

    for (const line of lines) {
      const match = /^([^:]+):\s*"(.*)"\s*$/.exec(line);
      const person = match?.[1]?.trim();
      const text = match?.[2]?.trim();
      if (!person || !text) return null;
      quotedPersons.push(person);
      quoteParts.push(`${person}: "${text}"`);
    }

    return {
      quoteText: quoteParts.join('\n'),
      quotedPersons: [...new Set(quotedPersons)],
    };
  }

  return null;
}

// Retain only a bounded number of messages. A negative configuration response
// is final. Transport failures, throttling and server errors have a short retry budget.
async function requestWithRetry(path: string, options?: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await apiFetch(path, options);
      if (attempt >= 2 || (response.status < 500 && ![408, 429].includes(response.status))) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt >= 2) throw error;
    }
    await delay(250 * 2 ** attempt);
  }
}

const pending: (() => void)[] = [];
let running = 0;

export async function handleQuoteMessage(message: Message): Promise<void> {
  if (!message.guild || message.author.bot) return;
  const parsedQuote = parseQuote(message.content);
  if (!parsedQuote) return;
  const guildId = message.guild.id;
  const context = { messageId: message.id, guildId, channel: message.channelId };
  if (pending.length >= 200) {
    logger.error(context, 'Quote queue full, capture skipped');
    return;
  }
  if (running >= 6) await new Promise<void>(resolve => pending.push(resolve));
  else running++;
  let stage = 'configuration';
  try {
    const monitoringConfig = await loadQuoteMonitoringConfig(guildId);
    if (!shouldMonitorMessage(message, monitoringConfig)) return;
    stage = 'capture';
    const response = await requestWithRetry('/api/Quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...parsedQuote, guildId,
        submitter: message.author.displayName || message.author.username,
        discordUserId: message.author.id,
        channelId: message.channelId,
        channelName: message.channel.isTextBased() && 'name' in message.channel ? message.channel.name : '',
        messageId: message.id,
        timestamp: message.createdAt.toISOString(),
      }),
    });
    if (!response.ok) throw new Error(`Quote capture returned ${response.status}`);
    logger.info(context, 'Quote saved');
    try {
      await message.react('\u{1f4dd}');
    } catch (error) {
      logger.warn({ ...context, error }, 'Quote saved, reaction failed');
    }
  } catch (error) {
    logger.error({ ...context, stage, error }, 'Quote processing failed');
  } finally {
    const next = pending.shift();
    if (next) next();
    else running--;
  }
}
