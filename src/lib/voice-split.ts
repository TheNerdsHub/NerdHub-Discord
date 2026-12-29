import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  channelMention,
  userMention,
} from 'discord.js';
import type { ChatInputCommandInteraction, Message, VoiceChannel } from 'discord.js';
import { logger } from '../utils/logger.js';
import { publishSharedResult } from './shared-reply.js';

const moveButton = 'sharedgame:move';
const cancelButton = 'sharedgame:cancel';
export const gamePicker = 'sharedgame:game';
const activeMoves = new Set<string>();

interface VoiceGroup {
  channel: VoiceChannel;
  players: string[];
  label: string;
}

// A roster must show every player, especially before anyone confirms a move.
export async function prepareTeamEmbed(
  interaction: ChatInputCommandInteraction,
  title: string,
  description: string,
): Promise<EmbedBuilder | null> {
  if (description.length > 4096) {
    await interaction.editReply({
      content: 'The team list is too long to show. Exclude spectators with `blacklist` or choose a smaller channel.',
      embeds: [],
      components: [],
    });
    return null;
  }
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(0x00ff00);
}

export function shufflePlayers(players: string[]): void {
  for (let last = players.length - 1; last > 0; last--) {
    const picked = Math.floor(Math.random() * (last + 1));
    const lastPlayer = players[last]!;
    players[last] = players[picked]!;
    players[picked] = lastPlayer;
  }
}

export function splitRemainingPlayers(players: string[], channelCount: number): string[][] {
  const count = Math.min(channelCount, players.length);
  return Array.from({ length: count }, (_, index) =>
    players.slice(Math.ceil((index * players.length) / count), Math.ceil(((index + 1) * players.length) / count)),
  );
}

export async function pickSplitGame(
  interaction: ChatInputCommandInteraction,
  message: Message,
): Promise<number | null> {
  const choice = await message
    .awaitMessageComponent({
      componentType: ComponentType.StringSelect,
      filter: async (click) => {
        if (click.customId !== gamePicker) return false;
        if (click.user.id === interaction.user.id) return true;
        await click
          .reply({ content: 'Only the command author can select a game.', flags: MessageFlags.Ephemeral })
          .catch(() => undefined);
        return false;
      },
      time: 120_000,
    })
    .catch(() => null);
  if (!choice) {
    await interaction.editReply({ content: 'Game selection expired.', components: [] }).catch(() => undefined);
    return null;
  }
  await choice.deferUpdate();
  return Number(choice.values[0]);
}

function checkMovePermissions(
  source: VoiceChannel,
  invokerId: string,
  groups: VoiceGroup[],
  roster = source.members,
): string | null {
  const { guild } = source;
  const invoker = guild.members.cache.get(invokerId);
  const bot = guild.members.me;
  const sourcePermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.MoveMembers];
  if (!invoker || !source.permissionsFor(invoker)?.has(sourcePermissions))
    return 'You need View Channel and Move Members in the source voice channel.';
  if (!bot || !source.permissionsFor(bot)?.has(sourcePermissions))
    return 'I need View Channel and Move Members in the source voice channel.';

  for (const { channel, players } of groups) {
    if (guild.channels.cache.get(channel.id)?.type !== ChannelType.GuildVoice)
      return 'A destination voice channel is no longer available.';
    if (channel.id === source.id) continue;
    const movePermissions = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.Connect,
      PermissionFlagsBits.MoveMembers,
    ];
    if (!channel.permissionsFor(invoker)?.has(movePermissions))
      return `You need View Channel, Connect, and Move Members in ${channelMention(channel.id)}.`;
    if (!channel.permissionsFor(bot)?.has(movePermissions))
      return `I need View Channel, Connect, and Move Members in ${channelMention(channel.id)}.`;
    if (channel.userLimit && new Set([...channel.members.keys(), ...players]).size > channel.userLimit)
      return `There isn’t room for the whole group in ${channelMention(channel.id)}.`;
    for (const id of players) {
      const player = roster.get(id);
      if (
        player &&
        !channel.permissionsFor(player)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
      )
        return `${userMention(id)} cannot join ${channelMention(channel.id)}.`;
    }
  }
  return null;
}

async function moveGroups(
  interaction: ChatInputCommandInteraction,
  source: VoiceChannel,
  groups: VoiceGroup[],
): Promise<{ success: boolean; content: string }> {
  const guild = source.guild;
  if (activeMoves.has(guild.id))
    return { success: false, content: 'A voice move is already running. Try again after it finishes.' };
  // Discord.js rebuilds the roster on every access. Refresh it once after confirmation.
  const roster = source.members;
  const permissionsError = checkMovePermissions(source, interaction.user.id, groups, roster);
  if (permissionsError) return { success: false, content: permissionsError };
  if (groups.some(({ players }) => players.some((id) => !roster.has(id))))
    return {
      success: false,
      content: 'The voice roster changed before confirmation. Run /sharedgame again to build a fresh split.',
    };

  activeMoves.add(guild.id);
  let moved = 0;
  let stayed = 0;
  const skipped: string[] = [];
  try {
    for (const { channel, players } of groups) {
      if (channel.id === source.id) {
        stayed += players.length;
        continue;
      }
      const arrivals: string[] = [];
      for (const id of players) {
        // GuildMember.voice reads the live voice state, including changes during earlier moves.
        const member = roster.get(id);
        const full =
          channel.userLimit && new Set([...channel.members.keys(), ...arrivals, id]).size > channel.userLimit;
        if (
          member?.voice.channelId !== source.id ||
          full ||
          !channel.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])
        ) {
          skipped.push(id);
          continue;
        }
        try {
          await member.voice.setChannel(channel.id, `NerdHub voice split requested by ${interaction.user.id}`);
          arrivals.push(id);
          moved++;
        } catch (error) {
          logger.warn({ error, memberId: id, channelId: channel.id }, 'Could not move player for sharedgame');
          skipped.push(id);
        }
      }
    }
  } finally {
    activeMoves.delete(guild.id);
  }

  const failures = skipped.length ? ` Couldn’t move ${skipped.length}: ${skipped.map(userMention).join(', ')}.` : '';
  return {
    success: skipped.length === 0,
    content: `Moved ${moved}. Already in the assigned channel: ${stayed}.${failures}`.slice(0, 2000),
  };
}

export async function confirmVoiceSplit(
  interaction: ChatInputCommandInteraction,
  source: VoiceChannel,
  groups: VoiceGroup[],
  title: string,
  note?: string,
  notice?: string,
): Promise<void> {
  const description = groups
    .map(
      ({ channel, players, label }) =>
        `**${label} (${players.length}) → ${channelMention(channel.id)}**\n${players.map(userMention).join(', ')}`,
    )
    .join('\n\n');
  const embed = await prepareTeamEmbed(interaction, title, note ? `${description}\n\n${note}` : description);
  if (!embed) return;
  const allowedMentions = { parse: [] as const };
  const permissionsError = checkMovePermissions(source, interaction.user.id, groups);
  if (permissionsError) {
    await interaction.editReply({ content: permissionsError, embeds: [embed], components: [], allowedMentions });
    return;
  }

  const actions = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(moveButton).setLabel('Move Players').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(cancelButton).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  );
  const message = await interaction.editReply({ embeds: [embed], components: [actions], allowedMentions });
  const decision = await message
    .awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: async (click) => {
        if (click.customId !== moveButton && click.customId !== cancelButton) return false;
        if (click.user.id === interaction.user.id) return true;
        await click
          .reply({
            content: 'Only the command author can confirm this split.',
            flags: MessageFlags.Ephemeral,
          })
          .catch(() => undefined);
        return false;
      },
      time: 120_000,
    })
    .catch(() => null);
  if (!decision) {
    await interaction.editReply({ content: 'Voice split expired.', components: [] }).catch(() => undefined);
    return;
  }
  await decision.deferUpdate();
  await interaction.editReply({
    content: decision.customId === cancelButton ? 'Voice split canceled.' : 'Moving players…',
    components: [],
  });
  if (decision.customId === cancelButton) return;

  const { success, content } = await moveGroups(interaction, source, groups);
  if (success) await publishSharedResult(interaction, embed, notice, content);
  else await interaction.editReply({ content, allowedMentions });
}
