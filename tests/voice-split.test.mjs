import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelType } from 'discord.js';
import { mockInteraction } from './support.mjs';
import { confirmVoiceSplit } from '../dist/lib/voice-split.js';

async function runSplit(count, { onConfirm, onMove, userLimit = 0, note } = {}) {
  const { interaction, calls } = mockInteraction();
  const players = Array.from({ length: count }, (_, i) => String(i + 1));
  const states = new Map();
  const moves = [];
  const denied = new Set();
  const destination = {
    id: '102', type: ChannelType.GuildVoice, userLimit, members: new Map(),
    permissionsFor: member => ({ has: () => !denied.has(member.id) }),
  };
  const guild = {
    id: 'guild',
    channels: { cache: new Map([[destination.id, destination]]) },
    members: { cache: new Map([[interaction.user.id, interaction.user]]), me: { id: 'bot' } },
  };
  let reads = 0;
  const source = {
    id: '101', guild,
    permissionsFor: () => ({ has: () => true }),
    // Discord.js rebuilds the channel collection but each member reads its current voice state.
    get members() {
      reads++;
      return new Map(players.filter(id => states.get(id)?.channelId === source.id)
        .map(id => [id, { id, get voice() { return states.get(id) ?? { channelId: null }; } }]));
    },
  };
  const context = { states, denied, destination };
  for (const id of players) {
    states.set(id, {
      channelId: source.id,
      async setChannel(channelId) {
        moves.push(id);
        this.channelId = channelId;
        onMove?.(id, context);
      },
    });
  }
  const edit = interaction.editReply;
  interaction.editReply = async value => {
    await edit(value);
    return { awaitMessageComponent: async () => ({
      customId: 'sharedgame:move', async deferUpdate() { onConfirm?.(context); },
    }) };
  };
  await confirmVoiceSplit(interaction, source, [{ channel: destination, players, label: 'Team' }], 'Split', note);
  return { reads, moves, published: calls.some(call => call.type === 'followUp'), summary: calls.at(-1).value.content };
}

test('a 100-player split reads the source roster once at preview and once at confirmation', async () => {
  const { reads, moves, published } = await runSplit(100);
  assert.equal(moves.length, 100);
  assert.equal(published, true);
  assert.equal(reads, 2);
});

test('the entire setup note counts toward the preview limit before confirmation', async () => {
  const { reads, moves, published, summary } = await runSplit(3, {
    note: 'x'.repeat(4080),
    onConfirm() { assert.fail('An incomplete preview must never enable confirmation'); },
  });
  assert.match(summary, /team list is too long/);
  assert.equal(reads, 0);
  assert.deepEqual(moves, []);
  assert.equal(published, false);
});

test('a player leaving before confirmation cancels the entire split', async () => {
  const { moves, published, summary } = await runSplit(3, { onConfirm: ({ states }) => states.delete('3') });
  assert.deepEqual(moves, []);
  assert.equal(published, false);
  assert.match(summary, /roster changed/);
});

test('moves skip disconnected, relocated and newly denied players and keep partial results private', async () => {
  const { moves, published, summary } = await runSplit(5, {
    onMove(id, { states, denied }) {
      if (id !== '1') return;
      states.delete('2');
      states.get('3').channelId = '103';
      denied.add('4');
    },
  });
  assert.deepEqual(moves, ['1', '5']);
  assert.equal(published, false);
  assert.match(summary, /Moved 2.*Couldn’t move 3: <@2>, <@3>, <@4>/);
});

test('capacity counts late arrivals and pending moves without counting a confirmed arrival twice', async () => {
  const { moves, published, summary } = await runSplit(4, {
    userLimit: 4,
    onMove(id, { destination }) {
      if (id === '1') destination.members.set('latecomer', {});
      if (id === '2') destination.members.set('2', {});
    },
  });
  assert.deepEqual(moves, ['1', '2', '3']);
  assert.equal(published, false);
  assert.match(summary, /Moved 3.*Couldn’t move 1: <@4>/);
});
