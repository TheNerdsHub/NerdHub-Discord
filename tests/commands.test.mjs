import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { ChannelType, Collection } from 'discord.js';
import { fail, mockApi, mockInteraction, run } from './support.mjs';

const { createClient } = await import('../dist/client.js');
const { loadCommands } = await import('../dist/handlers/commandLoader.js');
const client = createClient();
await loadCommands(client);

const get = name => client.commands.get(name);
const lookup = { name: 'Moonbase', appid: 42, platforms: { linux: true, windows: false },
  ownedBy: { steamId: ['first', 'missing'] }, genres: [{ description: 'Action' }],
  priceObservation: { status: 'stale' }, priceOverview: { finalFormatted: '¥1,480' } };

afterEach(() => mock.restoreAll());

test('command registry serializes every definition and preserves permission and range rules', async () => {
  assert.deepEqual([...client.commands.keys()].sort(), [
    'bracket', 'check-health', 'getgame', 'ping', 'quote-of-the-day', 'quote-status', 'random-quote',
    'randomgame', 'set-quote-channel', 'sharedgame',
  ]);
  for (const [name, command] of client.commands) {
    const data = command.data.toJSON();
    assert.equal(data.name, name);
    assert.ok(data.description);
    assert.equal(typeof command.execute, 'function');
  }
  assert.equal(get('quote-status').data.toJSON().default_member_permissions, '8');
  assert.equal(get('set-quote-channel').data.toJSON().default_member_permissions, '8');
  const limit = get('sharedgame').data.toJSON().options.find(option => option.name === 'limit');
  assert.deepEqual([limit.min_value, limit.max_value], [1, 25]);
});

test('bracket winner scopes autocomplete and updates to ready matches in the current guild', async () => {
  const id = '0123456789abcdef01234567';
  const guildId = '123456789012345678';
  const options = { subcommand: 'winner', bracket: id, match: 2, winner: 'Blue' };
  const manager = { guildId, memberPermissions: { has: flag => flag === 32n } };
  const matches = [
    { number: 1, first: 'A', second: 'B', winner: 'A' },
    { number: 2, first: 'Blue', second: 'Red', winner: null },
    { number: 3, first: 'A', second: null, firstFrom: 1, secondFrom: 2, winner: null },
  ];
  const command = get('bracket');
  let writes = 0;
  const fetch = mockApi(async request => {
    const url = new URL(request.url);
    assert.equal(url.searchParams.get('guildId'), guildId);
    if (url.pathname === '/api/brackets') return Response.json([{ id, name: 'Friday' }]);
    if (request.method === 'PUT') {
      assert.equal(url.pathname, '/api/brackets/' + id + '/winner');
      assert.deepEqual(await request.json(), { match: 2, winner: 'Blue', revision: 5 });
      if (++writes > 1) return fail(409);
      return Response.json({ name: 'Friday', matches: [...matches.slice(0, 2), { ...matches[2], second: 'Blue' }] });
    }
    assert.equal(url.pathname, '/api/brackets/' + id);
    return Response.json({ name: 'Friday', matches, revision: 5 });
  });
  await run(command, options, { guildId });
  assert.equal(fetch.mock.callCount(), 0);
  for (const [name, expected] of [['bracket', [id]], ['match', [2]], ['winner', ['Blue', 'Red']]]) {
    const choices = await command.autocomplete({ ...manager, respond: async data => data, options: {
      getSubcommand: () => 'winner',
      getFocused: () => ({ name, value: '' }), getString: key => options[key], getInteger: key => options[key],
    } });
    assert.deepEqual(choices.map(c => c.value), expected);
  }
  await run(command, { ...options, winner: 'A' }, manager);
  await run(command, { ...options, match: 1, winner: 'B' }, manager);
  assert.equal(writes, 0);
  const { embed } = await run(command, options, manager);
  assert.match(embed.description, /#2.*Blue won.*\n.*#3.*A vs Blue/);
  assert.match((await run(command, options, manager)).reply, /changed/);
});

test('bracket status shows the latest unfinished bracket to members and links to the browser URL', async () => {
  const command = get('bracket');
  const data = command.data.toJSON();
  assert.equal(data.default_member_permissions, undefined);
  assert.deepEqual(data.options.map(sub => sub.name), ['status', 'winner']);
  const id = '0123456789abcdef01234567';
  const guildId = '123456789012345678';
  const active = { id, name: 'Doubles', champion: null };
  const past = { id: 'abcdef0123456789abcdef01', name: 'Last week', champion: 'A' };
  const matches = [
    { round: 0, number: 1, first: 'A', second: 'B', winner: 'A' },
    { round: 0, number: 2, first: 'Blue', second: 'Red', winner: null },
    { round: 1, number: 3, first: 'A', second: null, secondFrom: 2, winner: null },
  ];
  const calls = mockApi(request => {
    const url = new URL(request.url);
    assert.equal(request.method, 'GET');
    assert.equal(url.searchParams.get('guildId'), guildId);
    if (url.pathname === '/api/brackets') return Response.json([{ template: true }, past, active]);
    assert.equal(url.pathname, '/api/brackets/' + id);
    return Response.json({ ...active, rounds: ['Semis', 'Final'], matches });
  });
  const { embed, reply } = await run(command, { subcommand: 'status' }, { guildId });
  assert.equal(calls.mock.callCount(), 2);
  assert.equal(embed.title, 'Doubles');
  assert.equal(embed.url, 'https://hub.example.org/brackets/' + id);
  assert.equal(reply.components[0].toJSON().components[0].url, embed.url);
  assert.match(embed.description, /1 of 3 matches complete.*1 ready/);
  assert.match(embed.fields[0].value, /\*\*A\*\* ✓ vs B\n#2.*Blue vs Red/);
  assert.match(embed.fields[1].value, /#3.*A vs Winner of #2/);
  for (const subcommand of ['status', 'winner']) {
    const choices = await command.autocomplete({ guildId, respond: async options => options, options: {
      getSubcommand: () => subcommand, getFocused: () => ({ name: 'bracket', value: '' }),
    } });
    assert.deepEqual(choices.map(c => c.value), subcommand === 'status' ? [past.id, id] : []);
  }
});

test('bracket status accepts a specific completed event and handles empty, missing and unavailable brackets', async () => {
  const command = get('bracket');
  const guild = { guildId: '123456789012345678' };
  const id = '0123456789abcdef01234567';
  const status = { subcommand: 'status' };
  const specific = { ...status, bracket: id };
  const done = { id, name: 'Finals', champion: 'Blue' };
  const responses = [
    Response.json([]), fail(404), fail(503), Response.json([done]),
    Response.json({ ...done, rounds: ['Final'], matches: [{ number: 1, round: 0, first: 'Blue', second: 'Red', winner: 'Blue' }] }),
  ];
  const calls = mockApi(() => responses.shift());
  assert.match((await run(command, status, guild)).reply, /No brackets/);
  assert.match((await run(command, specific, guild)).reply, /linked/);
  assert.match((await run(command, specific, guild)).reply, /Could not load/);
  assert.match((await run(command, status, guild)).embed.description, /Champion.*Blue/);
  assert.equal(calls.mock.callCount(), 5);
});

test('status without a configured public URL shows a path and keeps the internal address private', async t => {
  const { env } = await import('../dist/config.js');
  const original = env.NERDHUB_PUBLIC_URL;
  t.after(() => { env.NERDHUB_PUBLIC_URL = original; });
  env.NERDHUB_PUBLIC_URL = '';
  const id = '0123456789abcdef01234567';
  mockApi(() => Response.json({ name: 'Duel', rounds: ['Final'],
    matches: [{ number: 1, round: 0, first: 'A', second: 'B', winner: null }] }));
  const { embed, reply } = await run(get('bracket'), { subcommand: 'status', bracket: id }, { guildId: '123456789012345678' });
  assert.equal(embed.footer.text, 'NerdHub · /brackets/' + id);
  assert.equal(embed.url, undefined);
  assert.deepEqual(reply.components, []);
});

test('large status embeds retain all round headings and prioritize ready matches within Discord limits', async () => {
  const rounds = Array.from({ length: 7 }, (_, i) => 'Round ' + (i + 1));
  const matches = rounds.flatMap((_, round) => Array.from({ length: 64 >> round }, (_, i) => ({
    round, number: i + 1, first: 'A'.repeat(40), second: 'B'.repeat(40), winner: i === 63 ? null : 'A'.repeat(40),
  })));
  mockApi(() => Response.json({ name: 'Big bracket', rounds, matches }));
  const { embed } = await run(get('bracket'), { subcommand: 'status', bracket: '0123456789abcdef01234567' },
    { guildId: '123456789012345678' });
  assert.equal(embed.fields.length, 7);
  assert.match(embed.fields[0].value, /^#64/);
  assert.match(embed.fields[0].value, /more matches/);
  assert.ok(embed.fields.every(field => field.value.length <= 1024));
  assert.ok(embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length,
    embed.title.length + embed.description.length) <= 6000);
});

test('getgame validates options, encodes literal names, and distinguishes multiple matches, misses and errors', async () => {
  const fetch = mockApi(() => { throw new Error('Unexpected request'); });
  assert.match((await run(get('getgame'))).reply, /provide either/);
  assert.equal(fetch.mock.callCount(), 0);

  const name = 'A&B + 換';
  const steps = [
    [200, { matches: [{ appid: 1, name }, { appid: 2, name: 'Another title' }], hasMore: true }],
    [404, null], [502, null],
  ];
  fetch.mock.mockImplementation(async (url, options) => {
    const request = new Request(url, options);
    assert.equal(new URL(request.url).searchParams.get('name'), name);
    const [status, body] = steps.shift();
    return body ? Response.json(body) : fail(status);
  });
  const found = await run(get('getgame'), { name });
  assert.match(found.embed.description, /Another title/);
  assert.match(found.embed.footer.text, /first 10/);
  assert.match((await run(get('getgame'), { name })).reply, /No games found/);
  assert.match((await run(get('getgame'), { name })).reply, /error occurred/);
  assert.equal(fetch.mock.callCount(), 3);
});

test('getgame gives the App ID priority and returns a bounded embed with regional prices and owner fallbacks', async () => {
  mockApi(request => {
    assert.equal(new URL(request.url).search, '?appId=42');
    return Response.json({ game: { ...lookup, shortDescription: 'a'.repeat(5000) }, ownerLabels: { first: 'Alice' } });
  });
  const { embed } = await run(get('getgame'), { appid: 42, name: 'ignored' });
  assert.match(embed.url, /\/app\/42$/);
  assert.ok(embed.description.length <= 4096);
  assert.deepEqual(embed.fields.slice(0, 4).map(field => field.value), ['¥1,480 (last known)', '42', 'Linux', 'Action']);
  assert.match(embed.fields.at(-1).value, /Alice, Unknown User/);
});

test('getgame truncates an owner list at the Discord embed field limit', async () => {
  const ids = Array.from({ length: 70 }, (_, index) => `player-${index}`);
  const ownerLabels = Object.fromEntries(ids.map((id, index) => [id, `Library owner ${index}`]));
  mockApi(() => Response.json({ game: { ...lookup, ownedBy: { steamId: ids } }, ownerLabels }));
  const { embed } = await run(get('getgame'), { appid: 42 });
  const owners = embed.fields.find(field => field.name.includes('Owned By'));
  assert.equal(owners.value.length, 1024);
  assert.ok(owners.value.endsWith('...'));
});

test('randomgame forwards filters and can display long Steam metadata', async () => {
  mockApi(request => {
    const url = new URL(request.url);
    assert.equal(url.pathname, '/api/game-lookup/random');
    assert.deepEqual([...url.searchParams], [['genre', 'action'], ['platform', 'linux']]);
    return Response.json({ game: { ...lookup, name: 'x'.repeat(400), shortDescription: 'a'.repeat(5000) }, ownerLabels: {} });
  });
  const { embed } = await run(get('randomgame'), { genre: 'action', platform: 'linux' });
  assert.ok(embed, 'a long game title or description should still produce an embed');
  assert.ok(embed.title.length <= 256);
  assert.ok(embed.description.length <= 4096);
  assert.match(embed.fields[0].value, /last known/);
});

test('randomgame reports an empty result and a backend outage differently', async () => {
  const statuses = [404, 503];
  mockApi(() => fail(statuses.shift()));
  assert.match((await run(get('randomgame'))).reply, /No games found/);
  assert.match((await run(get('randomgame'))).reply, /error occurred/);
});

function member(name, user = {}) {
  return { displayName: name, user: { username: name, bot: false, ...user } };
}

function voiceSplitFixture(playerCount, { sourceIsA = false, denyBot = false } = {}) {
  const moves = [];
  const guild = {
    id: 'guild',
    channels: { cache: new Map() },
    members: { cache: new Map([['9007199254740993', { id: 'organizer' }]]), me: { id: 'bot' } },
  };
  function voice(id, name) {
    const channel = { id, name, guild, type: ChannelType.GuildVoice, members: new Map(), userLimit: 0,
      permissionsFor: entry => ({ has: () => !(denyBot && entry.id === 'bot' && name === 'Gaming B') }),
    };
    guild.channels.cache.set(id, channel);
    return channel;
  }
  const a = voice('101', 'Gaming A');
  const b = voice('102', 'Gaming B');
  const c = voice('103', 'Gaming C');
  const source = sourceIsA ? a : voice('104', 'Lounge');
  for (let index = 1; index <= playerCount; index++) {
    const id = String(index);
    const player = { id, ...member(`Player ${index}`), voice: {
      channelId: source.id,
      async setChannel(destination) {
        moves.push([id, destination]);
        source.members.delete(id);
        player.voice.channelId = destination;
        guild.channels.cache.get(destination).members.set(id, player);
      },
    } };
    source.members.set(id, player);
  }
  source.members.set('90', member('Spectator'));
  source.members.set('91', member('Bot', { bot: true }));
  return { a, b, c, source, guild, moves };
}

async function runVoiceSplit(fixture, options, choices) {
  const { a, b, source, guild } = fixture;
  const { interaction, calls } = mockInteraction({ channel: source, channel_a: a, channel_b: b, blacklist: 'spectator', ...options }, { guild });
  const editReply = interaction.editReply;
  const rejected = [];
  interaction.editReply = async value => {
    await editReply(value);
    return { awaitMessageComponent: async ({ filter }) => {
      const choice = choices.shift();
      if (!choice) throw new Error('Timed out');
      const click = { async deferUpdate() {}, ...choice, user: interaction.user };
      assert.equal(await filter({ ...click, user: { id: 'other' }, async reply(value) { rejected.push(value); } }), false);
      assert.equal(await filter(click), true);
      return click;
    } };
  };
  await get('sharedgame').execute(interaction);
  return { calls, rejected };
}

test('sharedgame moves only the shuffled team assigned to the other channel after confirmation', async () => {
  const fixture = voiceSplitFixture(8, { sourceIsA: true });
  const { calls, rejected } = await runVoiceSplit(fixture, { mode: 'teams' }, [{ customId: 'sharedgame:move' }]);
  const preview = calls.find(call => call.value?.components?.length).value.embeds[0].description;
  const assignedB = Array.from(preview.split('\n\n')[1].matchAll(/<@(\d+)>/g), match => match[1]);
  assert.equal(rejected.length, 1);
  assert.deepEqual(fixture.moves, assignedB.map(id => [id, fixture.b.id]));
  assert.equal(fixture.moves.length, 4);
  assert.match(calls.at(-1).value.content, /Moved 4.*Already in the assigned channel: 4/);
  assert.ok(fixture.source.members.has('90'));
  assert.ok(fixture.source.members.has('91'));
});

test('sharedgame leaves the roster in place when a move is canceled, permissions are missing, or a player leaves', async () => {
  const canceled = voiceSplitFixture(4);
  const cancel = await runVoiceSplit(canceled, { mode: 'teams' }, [{ customId: 'sharedgame:cancel' }]);
  assert.match(cancel.calls.at(-1).value.content, /canceled/);
  assert.deepEqual(canceled.moves, []);

  const blocked = voiceSplitFixture(4, { denyBot: true });
  const denied = await runVoiceSplit(blocked, { mode: 'teams' }, []);
  assert.match(denied.calls.at(-1).value.content, /I need .*Move Members/);
  assert.deepEqual(blocked.moves, []);

  const stale = voiceSplitFixture(4);
  const departed = await runVoiceSplit(stale, { mode: 'teams' }, [{
    customId: 'sharedgame:move',
    async deferUpdate() { stale.source.members.delete('1'); },
  }]);
  assert.match(departed.calls.at(-1).value.content, /roster changed/);
  assert.deepEqual(stale.moves, []);
});

test('sharedgame selects a game for A, fills it with owners, and splits the others between B and C', async () => {
  const fixture = voiceSplitFixture(9);
  mockApi(() => Response.json({
    games: [{ name: 'Moonbase', partyPlay: { minPlayers: 2, maxPlayers: 4 }, ownerSteamIds: ['1', '2', '3', '4'], buyersNeeded: 0 }],
    users: Array.from({ length: 9 }, (_, index) => ({ steamId: String(index + 1), discordId: String(index + 1) })),
    unresolved: [], partySize: 9, targetSize: 4, total: 1,
  }));
  const { calls } = await runVoiceSplit(fixture, { party_size: 4, channel_c: fixture.c }, [
    { customId: 'sharedgame:game', values: ['0'] }, { customId: 'sharedgame:move' },
  ]);
  assert.deepEqual(fixture.moves.filter(([, channel]) => channel === '101').map(([id]) => id).sort(), ['1', '2', '3', '4']);
  assert.equal(fixture.moves.filter(([, channel]) => channel === '102').length, 3);
  assert.equal(fixture.moves.filter(([, channel]) => channel === '103').length, 2);
  assert.match(calls.at(-1).value.content, /Moved 9/);
});

test('sharedgame uses the current voice channel, removes bots and spectators, and names buyers', async () => {
  const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
    ['1', member('Alice')], ['2', member('Bob')],
    ['4', member('Excluded display', { globalName: 'Someone to Skip' })], ['5', member('Bot', { bot: true })],
  ]) };
  mockApi(async request => {
    assert.deepEqual(await request.json(), { participants: ['1', '2'], discordIds: true, limit: 1, maxBuyers: 2 });
    return Response.json({ games: [{
      name: 'Moonbase', metacritic: { score: 93 }, missingSteamIds: ['steam2'],
      partyPlay: { minPlayers: 2, maxPlayers: 4, singleCopy: false },
      priceObservation: { status: 'priced' }, priceOverview: { finalFormatted: '$4.99', discountPercent: 50 },
    }],
      users: [{ discordId: '1', steamId: 'steam1' }, { discordId: '2', steamId: 'steam2' }],
      unresolved: [], partySize: 2, total: 5 });
  });
  const { calls, embed } = await run(get('sharedgame'), { blacklist: ' , SKIP ', limit: 1 }, { member: { voice: { channel: voice } } });
  assert.equal(calls.some(call => call.type === 'followUp'), false);
  assert.match(embed.title, /Lounge/);
  assert.match(embed.description, /Excluded display/);
  assert.match(embed.description, /Moonbase.*93\/100.*\$4\.99 \(50% off\).*Needs a copy: Bob/);
  assert.match(embed.footer.text, /Showing 1 of 5/);
  assert.match(embed.fields[0].value, /first 1 games/);
});

test('sharedgame handles manual input, no voice or users, ambiguous accounts, no common games, and server errors', async () => {
  const outcomes = [
    Response.json({ games: [], users: [], unresolved: ['Alice', 'Bob'], partySize: 2, total: 0 }),
    Response.json({ games: [], users: [{ steamId: 'steam1', username: 'Alice' }, { steamId: 'steam2', username: 'Bob' }], unresolved: [], partySize: 2, total: 0 }),
    fail(503),
  ];
  const fetch = mockApi(async request => {
    assert.deepEqual(await request.json(), { participants: ['Alice', 'Bob'], discordIds: false, limit: 10, maxBuyers: 0 });
    return outcomes.shift();
  });
  assert.match((await run(get('sharedgame'))).reply, /Select a voice channel/);
  assert.match((await run(get('sharedgame'), { users: ' Alice, , ' })).reply, /at least two people/);
  assert.equal(fetch.mock.callCount(), 0);
  const options = { users: ' Alice, , Bob ', max_buyers: 0 };
  assert.match((await run(get('sharedgame'), options)).reply, /Unlinked or ambiguous: Alice, Bob/);
  assert.match((await run(get('sharedgame'), options)).reply, /No shared games.*group of 2/);
  assert.match((await run(get('sharedgame'), options)).reply, /error occurred/);
});

test('sharedgame shows a single-copy host and counts guests without Steam accounts', async () => {
  const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map(
    Array.from({ length: 9 }, (_, index) => [String(index + 1), member(`Player ${index + 1}`)]),
  ) };
  mockApi(async request => {
    assert.equal((await request.json()).participants.length, 9);
    return Response.json({
      games: [{ name: 'Party Game', partyPlay: { minPlayers: 3, maxPlayers: 10, singleCopy: true }, hostSteamId: 'steam1', missingSteamIds: [] }],
      users: [{ steamId: 'steam1', discordId: '1' }], unresolved: ['2', '3', '4', '5', '6', '7', '8', '9'],
      partySize: 9, total: 1,
    });
  });
  const { embed, calls } = await run(get('sharedgame'), { channel: voice, max_buyers: 0 });
  assert.match(embed.description, /games for 9 players/);
  assert.match(embed.description, /One copy is enough\. Host: Player 1.*3–10 players/);
  assert.doesNotMatch(embed.description, /Needs a copy/);
  assert.match(calls.find(call => call.type === 'followUp').value.content, /Player 9.*count toward the party size/);
});

test('sharedgame shows free-to-claim games for a subgroup without linked owners or a purchase budget', async () => {
  mockApi(async request => {
    assert.deepEqual(await request.json(), {
      participants: ['Alice', 'Bob', 'Chris'], discordIds: false, limit: 10, maxBuyers: 0, partySize: 2,
    });
    return Response.json({
      games: [{ name: 'Counter-Strike 2', freeToClaim: true, partyPlay: { minPlayers: 2, maxPlayers: 5 } }],
      users: [], unresolved: ['Alice', 'Bob', 'Chris'], partySize: 3, targetSize: 2, total: 1,
    });
  });
  const { embed } = await run(get('sharedgame'), { users: 'Alice, Bob, Chris', party_size: 2, max_buyers: 0 });
  assert.match(embed.description, /Counter-Strike 2.*Free to claim.*2–5 players/);
  assert.doesNotMatch(embed.description, /Host:|Owners:|Needs a copy|copies needed/);
});

test('sharedgame looks for a smaller group within the roster and labels mods only when needed', async () => {
  const members = Array.from({ length: 8 }, (_, index) => [String(index + 1), member(`Player ${index + 1}`)]);
  const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map(members) };
  const users = members.map(([id]) => ({ steamId: id, discordId: id }));
  const fetch = mockApi(async request => {
    const body = await request.json();
    assert.deepEqual(body.participants, users.map(user => user.discordId));
    assert.ok([4, 6].includes(body.partySize));
    const games = [false, true].map(allPlayers => ({
      name: allPlayers ? 'Everyone Installs' : 'Host Installs',
      partyPlay: { minPlayers: 2, maxPlayers: 4, mod: { maxPlayers: 8, allPlayers } },
      priceOverview: { finalFormatted: '$4.99', discountPercent: 50 }, priceObservation: { status: 'priced' },
      ownerSteamIds: ['1', '2', '3', '4', '5'], buyersNeeded: Math.max(0, body.partySize - 5),
    }));
    return Response.json({ games, users, unresolved: [], partySize: 8, targetSize: body.partySize, total: games.length });
  });

  const options = { channel: voice };
  const vanilla = await run(get('sharedgame'), { ...options, party_size: 4 });
  assert.match(vanilla.embed.description, /4 players \(from 8 available\)/);
  assert.match(vanilla.embed.description, /Owners: Player 1.*2–4 players/);
  assert.doesNotMatch(vanilla.embed.description, /Mod required|copy needed/);

  const modded = await run(get('sharedgame'), { ...options, party_size: 6 });
  assert.match(modded.embed.description, /1 copy needed · up to 8 players · Mod required for the host/);
  assert.match(modded.embed.description, /1 copy needed · up to 8 players · Mod required for all players/);
  assert.match((await run(get('sharedgame'), { ...options, party_size: 9 })).reply, /Only 8 players/);
  assert.equal(fetch.mock.callCount(), 2);
});

test('sharedgame team mode uses only players in voice, balances both rosters, and accepts an explicit team size', async () => {
  const fetch = mockApi(() => { throw new Error('Team shuffling needs no Steam accounts'); });
  for (const [playerCount, team1Size, expected] of [[8, undefined, [4, 4]], [7, undefined, [4, 3]], [8, 5, [5, 3]]]) {
    const players = Array.from({ length: playerCount }, (_, index) => [String(index + 1), member(`Player ${index + 1}`)]);
    const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
      ...players, ['90', member('Spectator')], ['91', member('Bot', { bot: true })],
    ]) };
    const { embed } = await run(get('sharedgame'), { mode: 'teams', channel: voice, blacklist: 'spectator', team1_size: team1Size });
    const teams = embed.description.split('\n\n').map(team => Array.from(team.matchAll(/<@(\d+)>/g), match => match[1]));
    assert.deepEqual(teams.map(team => team.length), expected);
    assert.deepEqual(teams.flat().sort(), players.map(([id]) => id));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('sharedgame team mode validates the override against the filtered roster', async () => {
  const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
    ['1', member('Alice')], ['2', member('Bob')], ['3', member('Spectator')],
  ]) };
  const options = { mode: 'teams', channel: voice, blacklist: 'spectator' };
  assert.match((await run(get('sharedgame'), { ...options, team1_size: 2 })).reply, /must be between 1 and 1/);
  assert.match((await run(get('sharedgame'), { ...options, blacklist: 'spectator,bob' })).reply, /At least two players/);
});

for (const [name, suffix] of [['random-quote', 'random'], ['quote-of-the-day', 'daily']]) {
  test(`${name} preserves speaker lines without extra quotation marks`, async () => {
    const quoteText = 'Scout: "Ready?"\nMage: "Always."';
    mockApi(() => Response.json({ quoteText, quotedPersons: ['Scout', 'Mage'], submitter: 'Test', timestamp: '2026-01-01' }));
    assert.equal((await run(get(name))).embed.description, quoteText);
  });

  test(`${name} reports empty and failed archives and displays long quotes with missing attribution`, async () => {
    const outcomes = [fail(404), fail(503), Response.json({
      quoteText: 'Q'.repeat(5000), quotedPersons: [], submitter: '', timestamp: '2024-03-01T00:00:00Z',
    })];
    mockApi(request => {
      assert.equal(new URL(request.url).pathname, `/api/Quotes/${suffix}`);
      return outcomes.shift();
    });
    assert.match((await run(get(name))).reply, /No quotes/);
    assert.match((await run(get(name))).reply, /error occurred/);
    const { embed } = await run(get(name));
    assert.ok(embed, 'a valid archive record with optional display fields should still produce an embed');
    assert.ok(embed.description.length <= 4096);
    assert.ok(embed.fields.every(field => field.value));
  });
}

test('quote status distinguishes missing settings, deleted channels and service errors', async () => {
  const guild = { id: '100', channels: { cache: new Collection() } };
  const outcomes = [fail(404), Response.json({ categoryId: '20', categoryName: '#gone', updatedAt: '2024-01-01' }), fail(503)];
  mockApi(() => outcomes.shift());
  assert.match((await run(get('quote-status'), {}, { guild })).embed.description, /No Configuration/);
  assert.match((await run(get('quote-status'), {}, { guild })).embed.description, /Channel Not Found/);
  assert.match((await run(get('quote-status'), {}, { guild })).embed.description, /Failed to check/);
});

test('set-quote-channel validates channel type and lists only text children for category monitoring', async () => {
  const guild = { id: '100' };
  const category = { id: '20', name: 'Archive', type: ChannelType.GuildCategory,
    children: { cache: new Collection([['30', { type: ChannelType.GuildText, name: 'quotes' }],
      ['31', { type: ChannelType.GuildVoice, name: 'voice chat' }]]) } };
  const fetch = mockApi(async request => {
    assert.deepEqual(await request.json(), { guildId: '100', categoryId: '20', categoryName: 'Archive', channelType: 'category' });
    return Response.json({});
  });
  assert.equal((await run(get('set-quote-channel'), { channel: category })).calls.length, 0);
  assert.match((await run(get('set-quote-channel'), { channel: { type: ChannelType.GuildVoice } }, { guild })).reply,
    /select either a text channel or a category/);
  assert.equal(fetch.mock.callCount(), 0);
  const { embed } = await run(get('set-quote-channel'), { channel: category }, { guild });
  assert.match(embed.title, /Category Set/);
  assert.match(embed.description, /#quotes/);
  assert.doesNotMatch(embed.description, /voice chat/);
});

test('ping stays local and health differentiates a ready API, Mongo outage, and connection timeout', async () => {
  const outcomes = [
    Response.json({ timestamp: '2024-01-01T00:00:00Z', service: 'NerdHub', version: 'test-build', status: 'Ready' }),
    fail(503), fail(403), new DOMException('The operation timed out', 'TimeoutError'),
  ];
  const fetch = mockApi(request => {
    assert.equal(new URL(request.url).pathname, '/api/Version/ready');
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  assert.equal((await run(get('ping'))).reply, 'Pong!');
  assert.equal(fetch.mock.callCount(), 0);
  assert.match((await run(get('check-health'))).embed.title, /Healthy/);
  assert.match((await run(get('check-health'))).reply, /MongoDB is unavailable/);
  assert.match((await run(get('check-health'))).embed.fields.find(field => field.name.includes('Error')).value, /403/);
  assert.match((await run(get('check-health'))).embed.fields.find(field => field.name.includes('Error')).value, /Connection timeout/);
});
