import { EmbedBuilder } from 'discord.js';
import { sharedGameRow, type SharedResponse } from './party.js';
import type { SharedRoster } from './shared-roster.js';

export function sharedResults(
  response: SharedResponse,
  roster: SharedRoster,
  limit: number,
): { error: string } | { embed: EmbedBuilder; notice: string | undefined; shown: number } {
  const { games, users, unresolved, partySize, targetSize = partySize, total } = response;
  const { displayNames, blacklistedUsers, searchContext } = roster;
  const unlinked = unresolved.map((id) => displayNames.get(id) ?? id).join(', ');
  if (partySize < 2) {
    return { error: 'Select at least two distinct players to find shared games.' };
  }
  if (games.length === 0 && users.length === 0) {
    return {
      error: `No free-to-claim games fit a group of ${targetSize}. Link a Steam account to check for games players already own.${unlinked ? ` Unlinked or ambiguous: ${unlinked.slice(0, 1400)}` : ''}`,
    };
  }
  const notice = unlinked
    ? `Steam ownership is unknown for ${unlinked.slice(0, 1400)}. They count toward the party size and can join free-to-claim or single-copy games.`
    : undefined;
  const userLabels = new Map(
    users.map((user) => [
      user.steamId,
      (user.discordId ? displayNames.get(user.discordId) : undefined) ?? user.nickname ?? user.username,
    ]),
  );
  // Keep typed names and unresolved Steam IDs in the private notice.
  const guests = roster.manual
    ? unresolved.length
      ? [`${unresolved.length} unlinked ${unresolved.length === 1 ? 'guest' : 'guests'}`]
      : []
    : unresolved.map((id) => displayNames.get(id) ?? 'Guest');
  const userList = [...userLabels.values(), ...guests].join(', ');
  if (games.length === 0) {
    return {
      error:
        `No shared games match your filters for a group of ${targetSize}. Try a smaller party or use unverified:include to check shared titles.` +
        (notice ? `\n${notice}` : ''),
    };
  }

  const subgroup = targetSize < partySize;
  const available = subgroup ? ` (from ${partySize} available)` : '';
  const noun = total === 1 ? 'game' : 'games';
  let description = `\u{1F3AE} Found ${total} ${noun} for ${targetSize} players${available}.\n\n**\u{1F465} Players:** ${userList.slice(0, 800)}`;

  if (blacklistedUsers.length > 0) {
    description += `\n\n**\u{1F6AB} Blacklisted:** ${blacklistedUsers.join(', ').slice(0, 400)}`;
  }

  description += '\n\n**\u{1F3AF} Games:**';
  let shown = 0;
  for (const game of games) {
    const section = game.mode?.unverified ? 'Unverified games' : game.compatibilityUnknown ? 'Unverified cross-play' : '';
    const previous = games[shown - 1];
    const heading = section && (game.mode?.unverified ? !previous?.mode?.unverified : !previous?.compatibilityUnknown)
      ? '\n\n**' + section + '**' : '';
    const row = heading + sharedGameRow(game, shown + 1, targetSize, subgroup, userLabels);
    if (description.length + row.length > 4096) break;
    description += row;
    shown++;
  }

  if (!shown) {
    return { error: 'The results are too long to display. Try a smaller group.' };
  }
  const embed = new EmbedBuilder()
    .setTitle(`\u{1F3AE} Shared Games: ${searchContext}`)
    .setDescription(description)
    .setColor(0x00ff00)
    .setFooter({ text: `Showing ${shown} of ${total} ${noun} • Powered by NerdHub` })
    .setTimestamp();

  if (total > limit && shown === limit && limit < 25) {
    embed.addFields({
      name: '\u{1F4DD} Note',
      value: `Only showing first ${limit} ${limit === 1 ? 'game' : 'games'}. Use the \`limit\` parameter to see more (max 25).`,
    });
  }

  return { embed, notice, shown };
}
