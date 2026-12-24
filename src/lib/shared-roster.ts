import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { ChatInputCommandInteraction, VoiceChannel, GuildMember } from 'discord.js';

export interface SharedRoster {
  participants: string[];
  manual: boolean;
  voiceSource: VoiceChannel | undefined;
  destinations: VoiceChannel[];
  displayNames: Map<string, string>;
  searchContext: string;
  blacklistedUsers: string[];
  team1Size: number | null;
  requestedSize: number | null;
}

function applyBlacklist(
  members: Map<string, GuildMember>,
  blacklistString: string,
): { filteredMembers: Map<string, GuildMember>; blacklistedUsers: string[] } {
  const blacklistEntries = blacklistString
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);

  const filteredMembers = new Map<string, GuildMember>();
  const blacklistedUsers: string[] = [];

  for (const [memberId, member] of members) {
    const displayName = member.displayName.toLowerCase();
    const username = member.user.username.toLowerCase();
    const globalName = member.user.globalName?.toLowerCase() ?? '';

    const isBlacklisted = blacklistEntries.some(
      (entry) => displayName.includes(entry) || username.includes(entry) || globalName.includes(entry),
    );

    if (isBlacklisted) {
      blacklistedUsers.push(member.displayName);
    } else {
      filteredMembers.set(memberId, member);
    }
  }

  return { filteredMembers, blacklistedUsers };
}

export function sharedRoster(
  interaction: ChatInputCommandInteraction,
  teams: boolean,
): SharedRoster | { error: string } {
  const specifiedChannel = interaction.options.getChannel('channel');
  const blacklistString = interaction.options.getString('blacklist');
  const usersString = interaction.options.getString('users');
  const team1Size = interaction.options.getInteger('team1_size');
  const requestedSize = interaction.options.getInteger('party_size');
  const channelA = interaction.options.getChannel('channel_a');
  const channelB = interaction.options.getChannel('channel_b');
  const channelC = interaction.options.getChannel('channel_c');
  let destinations: VoiceChannel[] = [];
  if (channelA || channelB || channelC) {
    if (!channelA || !channelB || (teams && channelC)) {
      return {
        error: teams
          ? 'Choose destinations in both `channel_a` and `channel_b` for the two teams.'
          : 'Choose at least `channel_a` and `channel_b` to split the group into voice channels.',
      };
    }
    if (usersString || (!teams && requestedSize === null)) {
      return { error: 'Voice moves use a voice-channel roster. In Find Games mode, set a smaller `party_size`.' };
    }
    const ids = channelC ? [channelA.id, channelB.id, channelC.id] : [channelA.id, channelB.id];
    const selected = ids.map((id) => interaction.guild?.channels.cache.get(id));
    if (new Set(ids).size !== ids.length || selected.some((channel) => channel?.type !== ChannelType.GuildVoice)) {
      return { error: 'Choose distinct voice channels from this server.' };
    }
    destinations = selected as VoiceChannel[];
  }

  if (teams && usersString) {
    return { error: 'Team mode uses a voice channel. Use `blacklist` to exclude spectators.' };
  }
  if (!teams && team1Size !== null) {
    return { error: 'Select Shuffle Teams for `mode` to set `team1_size`.' };
  }
  if (teams && requestedSize !== null) {
    return { error: 'Use `party_size` in Find Games mode, or `team1_size` to change the team split.' };
  }

  const displayNames = new Map<string, string>();
  let participants: string[];
  let voiceSource: VoiceChannel | undefined;
  let searchContext = 'Manual Selection';
  let blacklistedUsers: string[] = [];
  if (usersString) {
    participants = usersString
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  } else {
    const member = interaction.member;
    const voice = specifiedChannel ?? (member && 'voice' in member ? member.voice.channel : null);
    if (voice?.type !== ChannelType.GuildVoice) {
      return {
        error: teams
          ? 'Select a voice channel or join one to shuffle teams.'
          : 'Select a voice channel, join one, or supply a list of users.',
      };
    }
    voiceSource = voice as VoiceChannel;
    if (!voiceSource.permissionsFor(interaction.user)?.has(PermissionFlagsBits.ViewChannel)) {
      return { error: 'You need View Channel in the source voice channel.' };
    }
    const bot = voiceSource.guild.members.me;
    if (!bot || !voiceSource.permissionsFor(bot)?.has(PermissionFlagsBits.ViewChannel)) {
      return { error: 'I need View Channel in the source voice channel.' };
    }
    let members = new Map<string, GuildMember>([...voiceSource.members].filter(([, entry]) => !entry.user.bot));
    if (blacklistString) {
      const excluded = applyBlacklist(members, blacklistString);
      members = excluded.filteredMembers;
      blacklistedUsers = excluded.blacklistedUsers;
    }
    for (const [id, entry] of members) displayNames.set(id, entry.displayName);
    participants = [...members.keys()];
    searchContext = voice.name ?? 'Voice Channel';
  }
  if (participants.length < 2) {
    return {
      error: teams
        ? 'At least two players are needed to shuffle teams.'
        : 'Select at least two people to find shared games.',
    };
  }

  if (requestedSize !== null && requestedSize > participants.length) {
    return { error: `Only ${participants.length} players were selected. Choose a smaller \`party_size\`.` };
  }
  if (destinations.length > 0 && requestedSize === participants.length) {
    return { error: 'Set `party_size` below the number of players to split the voice roster.' };
  }

  if (!teams && participants.length > 100)
    return { error: 'Choose up to 100 players or exclude spectators with `blacklist`.' };
  return {
    participants,
    manual: Boolean(usersString),
    voiceSource,
    destinations,
    displayNames,
    searchContext,
    blacklistedUsers,
    team1Size,
    requestedSize,
  };
}
