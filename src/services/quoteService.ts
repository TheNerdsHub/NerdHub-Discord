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
  const response = await apiFetch(`/api/QuoteCategories/guild/${guildId}`);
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
    logger.warn({ error, guildId }, 'Could not load quote monitoring configuration');
    return null;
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

export async function handleQuoteMessage(message: Message): Promise<void> {
  if (!message.guild || message.author.bot) return;
  const parsedQuote = parseQuote(message.content);
  if (!parsedQuote) return;

  const monitoringConfig = await loadQuoteMonitoringConfig(message.guild.id);
  if (!shouldMonitorMessage(message, monitoringConfig)) return;

  try {
    const response = await apiFetch(`/api/Quotes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        quoteText: parsedQuote.quoteText,
        quotedPersons: parsedQuote.quotedPersons,
        submitter: message.author.displayName || message.author.username,
        discordUserId: message.author.id,
        channelId: message.channelId,
        channelName: message.channel.isTextBased() && 'name' in message.channel ? (message.channel as { name: string }).name : null,
        messageId: message.id,
        timestamp: message.createdAt.toISOString(),
      }),
    });

    if (response.ok) {
      logger.info({ messageId: message.id, channel: message.channelId }, 'Quote saved');
      await message.react('📝');
    } else {
      logger.error({ status: response.status, body: await response.text() }, 'Failed to save quote');
    }
  } catch (error) {
    logger.error({ error }, 'Error saving quote');
  }
}
