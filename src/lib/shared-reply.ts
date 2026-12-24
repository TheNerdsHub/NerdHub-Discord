import type { ChatInputCommandInteraction, EmbedBuilder } from 'discord.js';
import { logger } from '../utils/logger.js';

export async function publishSharedResult(
  interaction: ChatInputCommandInteraction,
  embed: EmbedBuilder,
  notice?: string,
  summary?: string,
): Promise<void> {
  const allowedMentions = { parse: [] as const };
  // A follow-up immediately after a defer edits the original and inherits its
  // ephemeral flag. Resolve the private reply first, then post a new message.
  await interaction.editReply({
    content: notice ?? 'Posting results…',
    embeds: [],
    components: [],
    allowedMentions,
  });
  try {
    await interaction.followUp({ embeds: [embed], ...(summary && { content: summary }), allowedMentions });
  } catch (error) {
    logger.warn({ error }, 'Could not publish sharedgame results');
    await interaction.editReply({
      content: ['Could not post the result to the channel.', summary, notice].filter(Boolean).join('\n').slice(0, 2000),
      embeds: [embed],
      allowedMentions,
    });
    return;
  }
  if (!notice) await interaction.deleteReply().catch(() => undefined);
}
