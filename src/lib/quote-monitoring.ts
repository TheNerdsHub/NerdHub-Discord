import { ChannelType, type CategoryChannel } from 'discord.js';
import type { QuoteConfig } from '../types.js';

const descriptionLimit = 4096;

export async function readQuoteConfig(response: Response): Promise<QuoteConfig> {
  const config = (await response.json()) as {
    categoryId: string;
    categoryName: string;
    channelType?: QuoteConfig['type'] | null;
    updatedAt: string;
  };
  return {
    // Older records identify single channels with a leading #.
    type: config.channelType ?? (config.categoryName.startsWith('#') ? 'single' : 'category'),
    id: config.categoryId,
    name: config.categoryName,
    updatedAt: config.updatedAt,
  };
}

export function describeQuoteCategory(intro: string, category: CategoryChannel): string {
  const lines = category.children.cache
    .filter((channel) => channel.type === ChannelType.GuildText)
    .map((channel) => `\n\u2022 #${channel.name}`);
  if (!lines.length) return `${intro}\n\n*No text channels found in this category.*`;

  const heading = `${intro}\n\n**Monitoring channels:**`;
  const total = lines.length;
  let length = lines.reduce((sum, line) => sum + line.length, heading.length);
  let suffix = '';
  while (lines.length && length + suffix.length > descriptionLimit) {
    length -= lines.pop()!.length;
    suffix = `\n…and ${total - lines.length} more`;
  }
  return heading + lines.join('') + suffix;
}
