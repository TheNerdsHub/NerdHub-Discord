import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { ChannelType, Collection, MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { fail, mockApi, mockInteraction, run } from './support.mjs';

const { createClient } = await import('../dist/client.js');
const { loadCommands } = await import('../dist/handlers/commandLoader.js');
const { parseQuote } = await import('../dist/lib/quote-text.js');
const client = createClient();
await loadCommands(client);

const get = name => client.commands.get(name);
const lookup = { name: 'Moonbase', appid: 42, platforms: { linux: true, windows: false },
  listings: [{ store: { name: 'Steam', storeId: 'steam', url: 'https://store.steampowered.com/app/42', priority: 0 } }],
  ownedBy: { steamId: ['first', 'missing'] }, genres: [{ description: 'Action' }],
  priceObservation: { status: 'stale' }, priceOverview: { finalFormatted: '¥1,480' } };

afterEach(() => mock.restoreAll());

test('command registry serializes every definition and preserves permission and range rules', async () => {
  assert.deepEqual([...client.commands.keys()].sort(), [
    'bracket', 'check-health', 'find-quote', 'getgame', 'how-to-quote', 'ping', 'quote-of-the-day', 'quote-status',
    'random-quote', 'randomgame', 'set-quote-channel', 'sharedgame', 'shortlist',
  ]);
  for (const [name, command] of client.commands) {
    const data = command.data.toJSON();
    assert.equal(data.name, name);
    assert.ok(data.description);
    assert.equal(typeof command.execute, 'function');
  }
  assert.equal(get('quote-status').data.toJSON().default_member_permissions, '8');
  assert.equal(get('set-quote-channel').data.toJSON().default_member_permissions, '8');
  const options = get('sharedgame').data.toJSON().options;
  for (const channel of ['channel', 'channel_a', 'channel_b', 'channel_c']) {
    assert.deepEqual(options.find(option => option.name === channel).channel_types, [ChannelType.GuildVoice]);
  }
  const limit = options.find(option => option.name === 'limit');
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

test('a competitive bracket keeps result entry closed until the server locks picks', async () => {
  const id = '0123456789abcdef01234567';
  const manager = { guildId: '123456789012345678', memberPermissions: { has: flag => flag === 32n } };
  const command = get('bracket');
  mockApi(request => {
    assert.equal(request.method, 'GET');
    return Response.json({ name: 'Open', rounds: ['Final'], picksLocked: false, pickDeadline: '2030-01-01T12:00:00Z',
      matches: [{ number: 1, round: 0, first: 'A', second: 'B', winner: null }] });
  });
  const status = await run(command, { subcommand: 'status', bracket: id }, manager);
  assert.match(status.embed.description, /Picks close <t:/);
  const result = await run(command, { subcommand: 'winner', bracket: id, match: 1, winner: 'A' }, manager);
  assert.match(result.reply, /once picks close/);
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
  assert.equal(embed.url, 'https://hub.example.org/games/42');
  assert.match(embed.fields.at(-1).value, /store\.steampowered\.com\/app\/42/);
  assert.ok(embed.description.length <= 4096);
  assert.deepEqual(embed.fields.slice(0, 4).map(field => field.value), ['¥1,480 (last known)', '42', 'Linux', 'Action']);
  assert.match(embed.fields.find(field => field.name.includes('Owned By')).value, /Alice, Unknown User/);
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

test('both game embeds count additional owners without posting names, account IDs or private notes', async () => {
  const game = { ...lookup, ownerCount: 2, ownedBy: null,
    manualOwners: [{ name: 'Private One' }, { name: 'Private Two' }], notes: 'Private notes' };
  mockApi(() => Response.json({ game, ownerLabels: { steam123: 'Alice' } }));
  async function owners(command) {
    const { embed } = await run(get(command), { name: game.name });
    assert.doesNotMatch(JSON.stringify(embed), /Private|steam123/);
    return embed.fields.find(field => field.name.includes('Owned By')).value;
  }
  for (const command of ['getgame', 'randomgame']) {
    game.ownedBy = null;
    game.ownerCount = 2;
    assert.equal(await owners(command), '2 recorded owners');
    game.ownerCount = 1;
    assert.equal(await owners(command), '1 recorded owner');
    game.ownerCount = 0;
    assert.equal(await owners(command), 'No recorded owners');
    game.ownerCount = 2;
    game.ownedBy = { steamId: ['steam123', 'steam123'] };
    assert.equal(await owners(command), 'Alice, 1 other owner');
  }
});

test('a matched edition keeps its title alongside the merged game and the selected release status', async () => {
  const game = { ...lookup, matchedEditionId: 'b',
    editions: [{ id: 'a', name: lookup.name }, { id: 'b', name: 'Moonbase Deluxe' }],
    releaseDate: { comingSoon: true, date: 'Dec 12, 2027' } };
  mockApi(() => Response.json({ game }));
  for (const command of ['getgame', 'randomgame']) {
    const { embed } = await run(get(command), { name: 'deluxe' });
    assert.ok(embed.title.endsWith('Moonbase'));
    assert.equal(embed.fields.find(field => field.name === 'Edition').value, 'Moonbase Deluxe');
    if (command === 'getgame')
      assert.equal(embed.fields.find(field => field.name.includes('Release Date')).value, 'Dec 12, 2027 (coming soon)');
  }
  for (const date of ['Coming Soon', null]) {
    game.releaseDate.date = date;
    const { embed } = await run(get('getgame'), { name: 'deluxe' });
    assert.equal(embed.fields.find(field => field.name.includes('Release Date')).value, 'Coming soon');
  }
});

test('game filter autocomplete reflects configured names, aliases, roles and visibility immediately', async () => {
  const base = { aliases: [], rules: [], order: 1 };
  const entries = [
    { ...base, name: 'Hidden', platform: true, hidden: true },
    { ...base, name: 'Retired', source: true, retired: true },
    { ...base, name: 'Social', showOnProfile: true },
    { ...base, name: 'Station', system: true },
    { ...base, name: 'Console', platform: true, aliases: ['ABC'], order: 5 },
    { ...base, name: 'Retail', store: true, aliases: ['E-G.S', 'Epic'],
      rules: [{ role: 'store', alias: 'ABC', platformId: 'console' }] },
  ];
  mockApi(request => {
    assert.equal(new URL(request.url).pathname, '/api/platforms');
    return Response.json({ entries });
  });
  async function choices(command, name, value = '') {
    const target = get(command);
    assert.equal(target.data.toJSON().options.find(option => option.name === name).autocomplete, true);
    const result = await target.autocomplete({ options: { getFocused: () => ({ name, value }) },
      respond: async values => values });
    return result.map(item => item.value);
  }
  assert.deepEqual(await choices('randomgame', 'platform'), ['Station', 'Console']);
  assert.deepEqual(await choices('sharedgame', 'store'), ['Retail', 'Console']);
  assert.deepEqual(await choices('sharedgame', 'store', 'abc'), ['Console']);
  assert.deepEqual(await choices('sharedgame', 'store', 'EGS'), ['Retail']);
  entries.at(-1).name = 'Renamed';
  assert.deepEqual(await choices('sharedgame', 'store', 'egs'), ['Renamed']);
  entries.at(-1).aliases = [];
  assert.deepEqual(await choices('sharedgame', 'store', 'EGS'), []);
  entries.push({ ...base, name: 'Cloud Store', store: true, availabilityGroup: 'Cloud' },
    { ...base, name: 'Pocket One', platform: true, availabilityGroup: 'Pocket' },
    { ...base, name: 'Pocket Two', platform: true, availabilityGroup: 'pocket' },
    { ...base, name: 'Tablet', system: true, cardLabel: 'Portable' },
    { ...base, name: 'Private', platform: true, availabilityGroup: 'Private Family', hidden: true });
  assert.deepEqual(await choices('randomgame', 'platform', 'cloud'), ['Cloud']);
  assert.deepEqual(await choices('randomgame', 'platform', 'pocket'), ['Pocket', 'Pocket One', 'Pocket Two']);
  assert.deepEqual(await choices('randomgame', 'platform', 'portable'), ['Portable']);
  assert.deepEqual(await choices('randomgame', 'platform', 'private'), []);
  assert.deepEqual(await choices('sharedgame', 'store', 'cloud'), ['Cloud Store']);
  entries.length = 0;
  assert.deepEqual(await choices('randomgame', 'platform'), []);
  entries.push(...Array.from({ length: 30 }, (_, i) => ({ ...base, name: 'Store' + i, store: true })));
  assert.equal((await choices('sharedgame', 'store')).length, 25);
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
  assert.equal(embed.url, 'https://hub.example.org/games/42');
  assert.equal(embed.fields.at(-1).name, 'Storefronts');
  assert.match(embed.fields.at(-1).value, /store\.steampowered\.com\/app\/42/);
});

test('randomgame reports an empty result and a backend outage differently', async () => {
  const statuses = [404, 503];
  mockApi(() => fail(statuses.shift()));
  assert.match((await run(get('randomgame'))).reply, /No games found/);
  assert.match((await run(get('randomgame'))).reply, /error occurred/);
});

const readable = {
  guild: { members: { me: { id: 'bot' } } },
  permissionsFor: () => ({ has: () => true }),
};

function member(name, user = {}) {
  return { displayName: name, user: { username: name, bot: false, ...user } };
}

function voiceSplitFixture(playerCount, { sourceIsA = false, denyBot = false, playerId = String } = {}) {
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
    const id = playerId(index);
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

test('sharedgame works with only the documented channel permissions and detects revoked Connect', async () => {
  const { ViewChannel, MoveMembers, Connect } = PermissionFlagsBits;
  const fixture = voiceSplitFixture(4);
  const { source, a, b, moves } = fixture;
  source.permissionsFor = () => new PermissionsBitField(ViewChannel);
  const roster = await run(get('sharedgame'), { mode: 'teams', channel: source });
  assert.equal(roster.calls.at(-1).type, 'followUp');
  assert.equal(moves.length, 0);

  source.permissionsFor = () => new PermissionsBitField([ViewChannel, MoveMembers]);
  const permissions = entry => new PermissionsBitField(['organizer', 'bot'].includes(entry.id)
    ? [ViewChannel, MoveMembers, Connect] : [ViewChannel, Connect]);
  a.permissionsFor = b.permissionsFor = permissions;
  const revoked = await runVoiceSplit(fixture, { mode: 'teams' }, [{
    customId: 'sharedgame:move',
    async deferUpdate() {
      a.permissionsFor = entry => entry.id === 'bot' ? permissions(entry).remove(Connect) : permissions(entry);
    },
  }]);
  assert.equal(moves.length, 0);
  assert.ok(!revoked.calls.some(call => call.type === 'followUp'));
  assert.match(revoked.calls.at(-1).value.content, /I need .*Connect/);

  a.permissionsFor = permissions;
  const success = await runVoiceSplit(fixture, { mode: 'teams' }, [{ customId: 'sharedgame:move' }]);
  assert.equal(success.calls.at(-1).type, 'followUp');
  assert.equal(moves.length, 4);
});

test('sharedgame moves only the shuffled team assigned to the other channel after confirmation', async () => {
  const fixture = voiceSplitFixture(8, { sourceIsA: true });
  const { calls, rejected } = await runVoiceSplit(fixture, { mode: 'teams' }, [{ customId: 'sharedgame:move' }]);
  const preview = calls.find(call => call.value?.components?.length).value.embeds[0].description;
  const assignedB = Array.from(preview.split('\n\n')[1].matchAll(/<@(\d+)>/g), match => match[1]);
  assert.equal(rejected.length, 1);
  assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
  assert.equal(calls.at(-1).type, 'followUp');
  assert.equal(calls.at(-1).value.embeds[0].description, preview);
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
  for (const { calls } of [cancel, denied, departed]) {
    assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
    assert.ok(!calls.some(call => call.type === 'followUp'));
  }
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
  const voice = { ...readable, type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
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
  const { calls, embed } = await run(get('sharedgame'), { blacklist: ' , SKIP ', limit: 1, max_buyers: 2 }, { member: { voice: { channel: voice } } });
  assert.deepEqual(calls.map(call => call.type), ['defer', 'edit', 'followUp']);
  assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
  assert.equal(calls.at(-1).value.flags, undefined);
  assert.match(embed.title, /Lounge/);
  assert.match(embed.description, /Excluded display/);
  assert.match(embed.description, /Moonbase.*93\/100.*\$4\.99 \(50% off\).*Needs a copy: Bob/);
  assert.match(embed.footer.text, /Showing 1 of 5/);
  assert.match(embed.fields[0].value, /first 1 game\./);
});

test('sharedgame always takes the amount, status and discount from the same offer', async () => {
  const { sharedGameRow } = await import('../dist/lib/party.js');
  const game = { name: 'Moonbase', buyersNeeded: 1, missingSteamIds: ['2'],
    priceOverview: { finalFormatted: '$8', discountPercent: 90 },
    bestOffer: { store: 'GOG', status: 'priced', price: { finalFormatted: ' ', final: 345, currency: 'USD' } } };
  const row = () => sharedGameRow(game, 1, 2, false, new Map([['2', 'Bob']]));
  assert.match(row(), /3\.45 USD · GOG · Needs a copy: Bob/);
  game.bestOffer.price.discountPercent = 30;
  assert.match(row(), /3\.45 USD · GOG \(30% off\)/);
  game.bestOffer.status = 'stale';
  assert.match(row(), /3\.45 USD \(last known\) · Needs a copy: Bob/);
  game.bestOffer.status = 'priced';
  game.bestOffer.expiry = '2020-01-01T00:00:00Z';
  assert.match(row(), /Offer expired · Needs a copy: Bob/);
  game.bestOffer.expiry = 'invalid';
  assert.match(row(), /Price unavailable · Needs a copy: Bob/);
});

test('sharedgame never fills missing host, owner or buyer labels with account IDs', async () => {
  const { sharedGameRow } = await import('../dist/lib/party.js');
  const unknown = '76561198000000000';
  for (const identity of [{ hostSteamId: unknown }, { ownerSteamIds: [unknown] }, { missingSteamIds: [unknown] }]) {
    const row = sharedGameRow({ name: 'Moonbase', ...identity }, 1, 2, true, new Map());
    assert.match(row, /Unknown player/);
    assert.ok(!row.includes(unknown));
  }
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
  assert.match((await run(get('sharedgame'), options)).reply.content, /error occurred/);
});

test('sharedgame shows a single-copy host and counts guests without Steam accounts', async () => {
  const voice = { ...readable, type: ChannelType.GuildVoice, name: 'Lounge', members: new Map(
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
  assert.match(embed.description, /1 game for 9 players/);
  assert.match(embed.description, /One copy is enough\. Host: Player 1.*3–10 players/);
  assert.doesNotMatch(embed.description, /Needs a copy/);
  assert.match(calls.find(call => call.type === 'edit').value.content, /Player 9.*count toward the party size/);
  assert.equal(calls.at(-1).type, 'followUp');
  assert.equal(calls.at(-1).value.content, undefined);
});

test('sharedgame identifies ad-supported access and keeps the upgrade optional', async () => {
  mockApi(async () => Response.json({
    games: [{ name: 'Mobile Party', freeToClaim: true, buyersNeeded: 0,
      mode: { minPlayers: 2, maxPlayers: 8, stores: ['Steam', 'Google Play'], connection: 'online',
        freeVersion: { store: 'Google Play', withAds: true, adFreePrice: '1.99 USD' } } }],
    users: [], unresolved: ['Alice', 'Bob'], partySize: 2, targetSize: 2, total: 1,
  }));
  const { embed } = await run(get('sharedgame'), { users: 'Alice, Bob', max_buyers: 0 });
  assert.match(embed.description, /Mobile Party.*Free with ads on Google Play.*Ad-free option 1.99 USD/);
  assert.doesNotMatch(embed.description, /Free to claim|Needs a copy|Host:/);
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
  assert.match(embed.description, /3 unlinked guests/);
  assert.doesNotMatch(embed.description, /Alice|Bob|Chris/);
  assert.doesNotMatch(embed.description, /Host:|Owners:|Needs a copy|copies needed/);
});

test('sharedgame looks for a smaller group within the roster and labels mods only when needed', async () => {
  const members = Array.from({ length: 8 }, (_, index) => [String(index + 1), member(`Player ${index + 1}`)]);
  const voice = { ...readable, type: ChannelType.GuildVoice, name: 'Lounge', members: new Map(members) };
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
    const voice = { ...readable, type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
      ...players, ['90', member('Spectator')], ['91', member('Bot', { bot: true })],
    ]) };
    const { embed } = await run(get('sharedgame'), { mode: 'teams', channel: voice, blacklist: 'spectator', team1_size: team1Size });
    const teams = embed.description.split('\n\n').map(team => Array.from(team.matchAll(/<@(\d+)>/g), match => match[1]));
    assert.deepEqual(teams.map(team => team.length), expected);
    assert.deepEqual(teams.flat().sort(), players.map(([id]) => id));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

for (const move of [false, true]) {
  test(`sharedgame ${move ? 'move preview' : 'shuffle'} includes all players at 4096 characters and stops privately at 4097`, async () => {
    // With 170 players, using 14 shorter IDs fits exactly. The preview also includes two channel mentions.
    const shortIds = move ? 32 : 14;
    for (const extra of [0, 1]) {
      const fixture = voiceSplitFixture(170, {
        playerId: i => String((i <= shortIds - extra ? 10n ** 17n : 10n ** 18n) + BigInt(i)),
      });
      const { calls } = move
        ? await runVoiceSplit(fixture, { mode: 'teams' }, [{ customId: 'sharedgame:move' }])
        : await run(get('sharedgame'), { mode: 'teams', channel: fixture.source, blacklist: 'spectator' });
      assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
      if (extra) {
        assert.deepEqual(calls.map(call => call.type), ['defer', 'edit']);
        assert.match(calls[1].value.content, /team list is too long.*blacklist.*smaller channel/);
        assert.deepEqual(calls[1].value.embeds, []);
        assert.deepEqual(calls[1].value.components, []);
        assert.deepEqual(fixture.moves, []);
      } else {
        assert.equal(calls.at(-1).type, 'followUp');
        const { description } = calls.at(-1).value.embeds[0];
        assert.equal(description.length, 4096);
        assert.equal(new Set(description.match(/<@\d+>/g)).size, 170);
        assert.equal(fixture.moves.length, move ? 170 : 0);
      }
    }
  });
}

test('sharedgame team mode validates the override against the filtered roster', async () => {
  const voice = { ...readable, type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
    ['1', member('Alice')], ['2', member('Bob')], ['3', member('Spectator')],
  ]) };
  const options = { mode: 'teams', channel: voice, blacklist: 'spectator' };
  assert.match((await run(get('sharedgame'), { ...options, team1_size: 2 })).reply, /must be between 1 and 1/);
  assert.match((await run(get('sharedgame'), { ...options, blacklist: 'spectator,bob' })).reply, /At least two players/);
});

test('how-to-quote privately shows examples that the quote parser accepts without calling the API', async () => {
  const fetch = mockApi(() => assert.fail('Static quote help should not fetch any quotes'));
  const { calls, reply, embed } = await run(get('how-to-quote'), {}, { guild: { id: '100' } });
  assert.deepEqual(calls.map(call => call.type), ['reply']);
  assert.equal(reply.flags, MessageFlags.Ephemeral);
  assert.equal(reply.embeds.length, 1);
  assert.equal(embed.title, 'How to Quote');
  assert.equal(embed.description, `In a channel in the Quotes category:

**Single-person quote format:**
> "This is a single-person quote" - Quotee

**Multi-person quote format (2+):**
> Quotee 1: "This is a multi-person quote"
> Quotee 2: "Notice how it spans multiple lines"`);
  const examples = embed.description.split('\n').filter(line => line.startsWith('> ')).map(line => line.slice(2));
  assert.deepEqual(parseQuote(examples[0]).quotedPersons, ['Quotee']);
  assert.deepEqual(parseQuote(examples.slice(1).join('\n')).quotedPersons, ['Quotee 1', 'Quotee 2']);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const [name, suffix] of [['random-quote', 'random'], ['quote-of-the-day', 'daily']]) {
  test(`${name} preserves speaker lines without extra quotation marks`, async () => {
    const quoteText = 'Scout: "Ready?"\nMage: "Always."';
    mockApi(() => Response.json({ quoteText, quotedPersons: ['Scout', 'Mage'], submitter: 'Test', timestamp: '2026-01-01' }));
    assert.equal((await run(get(name), {}, { guild: { id: '100' } })).embed.description, quoteText);
  });

  test(`${name} reports empty and failed archives and displays long quotes with missing attribution`, async () => {
    const outcomes = [fail(404), fail(503), Response.json({
      quoteText: 'Q'.repeat(5000), quotedPersons: [], submitter: '', timestamp: '2024-03-01T00:00:00Z',
    })];
    mockApi(request => {
      assert.equal(new URL(request.url).searchParams.get('guildId'), '100');
      assert.equal(new URL(request.url).pathname, `/api/Quotes/${suffix}`);
      return outcomes.shift();
    });
    assert.match((await run(get(name), {}, { guild: { id: '100' } })).reply, /No quotes/);
    assert.match((await run(get(name), {}, { guild: { id: '100' } })).reply, /error occurred/);
    const { embed } = await run(get(name), {}, { guild: { id: '100' } });
    assert.ok(embed, 'a valid archive record with optional display fields should still produce an embed');
    assert.ok(embed.description.length <= 4096);
    assert.ok(embed.fields.every(field => field.value));
  });
}

test('quote status distinguishes missing settings, deleted channels and service errors', async () => {
  const guild = { id: '100', channels: { cache: new Collection() } };
  const outcomes = [fail(404), Response.json({ categoryId: '20', categoryName: '#gone', updatedAt: '2024-01-01' }), fail(503)];
  mockApi(() => outcomes.shift());
  assert.match((await run(get('quote-status'), {}, { guild, memberPermissions: { has: flag => flag === 8n } })).embed.description, /No Configuration/);
  assert.match((await run(get('quote-status'), {}, { guild, memberPermissions: { has: flag => flag === 8n } })).embed.description, /Channel Not Found/);
  assert.match((await run(get('quote-status'), {}, { guild, memberPermissions: { has: flag => flag === 8n } })).embed.description, /Failed to check/);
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
  assert.match((await run(get('set-quote-channel'), { channel: { type: ChannelType.GuildVoice } }, { guild, memberPermissions: { has: flag => flag === 8n } })).reply,
    /select either a text channel or a category/);
  assert.equal(fetch.mock.callCount(), 0);
  const { embed } = await run(get('set-quote-channel'), { channel: category }, { guild, memberPermissions: { has: flag => flag === 8n } });
  assert.match(embed.title, /Category Set/);
  assert.match(embed.description, /#quotes/);
  assert.doesNotMatch(embed.description, /voice chat/);
});

for (const count of [0, 1, 45]) {
  test(`quote confirmation and status show whole channel names and any remaining count for ${count} text channels`, async () => {
    const names = Array.from({ length: count }, (_, i) => `channel-${i}`.padEnd(92, 'x'));
    const children = new Collection(names.map(name => [name, { name, type: ChannelType.GuildText }]));
    children.set('voice', { name: 'voice-chat', type: ChannelType.GuildVoice });
    const channel = { id: '20', name: 'Archive', type: ChannelType.GuildCategory, children: { cache: children } };
    const guild = { id: '100', channels: { cache: new Collection([[channel.id, channel]]) } };
    const admin = { guild, memberPermissions: { has: flag => flag === PermissionFlagsBits.Administrator } };
    const methods = [];
    let saved;
    mockApi(async request => {
      methods.push(request.method);
      if (request.method === 'POST') saved = await request.json();
      return Response.json({ ...saved, updatedAt: '2024-01-01' });
    });

    const confirmation = await run(get('set-quote-channel'), { channel }, admin);
    const status = await run(get('quote-status'), {}, admin);
    assert.deepEqual(methods, ['POST', 'GET']);
    assert.match(confirmation.embed.title, /Category Set/);
    assert.match(status.embed.title, /Monitoring Status/);
    for (const { embed: { description } } of [confirmation, status]) {
      assert.ok(description.length <= 4096);
      assert.match(description, /Archive/);
      assert.doesNotMatch(description, /voice-chat/);
      if (!count) {
        assert.match(description, /No text channels/);
        continue;
      }
      const listed = [...description.matchAll(/^\u2022 #(.+)$/gm)].map(match => match[1]);
      assert.ok(listed.length > 0);
      assert.deepEqual(listed, names.slice(0, listed.length));
      if (count === 1) assert.doesNotMatch(description, /more$/);
      else {
        assert.ok(listed.length < count);
        assert.ok(description.endsWith(`and ${count - listed.length} more`));
      }
    }
  });
}

test('quote monitoring reports a failed save and does not retry it', async () => {
  const channel = { id: '20', name: 'quotes', type: ChannelType.GuildText };
  const admin = { guild: { id: '100' }, memberPermissions: { has: () => true } };
  const fetch = mockApi(() => fail(503));
  const { embed } = await run(get('set-quote-channel'), { channel }, admin);
  assert.equal(fetch.mock.callCount(), 1);
  assert.match(embed.description, /Failed to set quote monitoring/);
});

test('a rejected confirmation embed falls back to a saved message without repeating the POST', async () => {
  const channel = { id: '20', name: 'quotes', type: ChannelType.GuildText };
  const admin = { guild: { id: '100' }, memberPermissions: { has: () => true } };
  const fetch = mockApi(() => Response.json({}));
  const { interaction, calls } = mockInteraction({ channel }, admin);
  const edit = mock.method(interaction, 'editReply');
  edit.mock.mockImplementationOnce(async () => { throw new Error('Rejected embed'); });
  await get('set-quote-channel').execute(interaction);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].method, 'POST');
  assert.equal(edit.mock.callCount(), 2);
  assert.match(calls.at(-1).value, /Quote monitoring was saved/);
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
  const healthy = (await run(get('check-health'))).embed;
  assert.match(healthy.title, /Healthy/);
  assert.equal(healthy.fields[0].value, 'https://hub.example.org/api/Version/ready');
  assert.doesNotMatch(JSON.stringify(healthy), /nerdhub.invalid/);
  assert.match((await run(get('check-health'))).reply, /MongoDB is unavailable/);
  assert.match((await run(get('check-health'))).embed.fields.find(field => field.name.includes('Error')).value, /403/);
  assert.match((await run(get('check-health'))).embed.fields.find(field => field.name.includes('Error')).value, /Connection timeout/);
});

test('both game embeds use selected-edition platform groups without inferring ownership or sibling support', async () => {
  const availability = {
    platforms: ['PC', 'PlayStation', 'Nintendo', 'Android', 'iOS'],
    stores: ['Microsoft Store', 'PlayStation', 'Nintendo', 'Google Play', 'App Store'],
  };
  const game = { ...lookup, appid: null, availability, librarySource: 'Xbox', ownedBy: null,
    listings: availability.stores.map((name, index) => ({ store: { name, url: 'https://example.org/' + index } })) };
  mockApi(() => Response.json({ game, platformLabels: ['Windows', 'Xbox 360'] }));
  for (const command of ['getgame', 'randomgame']) {
    const { embed } = await run(get(command), { name: game.name });
    assert.equal(embed.fields.find(field => field.name.includes('Platforms')).value, availability.platforms.join(', '));
    assert.equal(embed.fields.find(field => field.name.includes('Owned By')).value, 'Unknown');
    const links = embed.fields.find(field => field.name === 'Storefronts').value;
    assert.match(links, /Microsoft Store.*PlayStation.*Nintendo.*Google Play.*App Store/);
  }
  availability.platforms = [];
  const { embed } = await run(get('randomgame'));
  assert.equal(embed.fields.find(field => field.name.includes('Platforms')).value, 'Unknown');
});

test('a non-Steam match links back to its own edition even under a Steam parent', async () => {
  const matchedEditionId = '671ad0000000000000000017';
  const game = { ...lookup, matchedEditionId, listings: [], availability: { platforms: ['Nintendo'], stores: [] } };
  mockApi(() => Response.json({ game, platformLabels: ['Windows', 'Nintendo Switch'] }));
  const { embed } = await run(get('getgame'), { name: game.name });
  assert.equal(embed.url, 'https://hub.example.org/games/' + matchedEditionId);
  assert.equal(embed.fields.find(field => field.name.includes('Platforms')).value, 'Nintendo');
  assert.ok(embed.fields.every(field => !field.name.includes('App ID')));
  game.matchedAppId = 43;
  const steam = await run(get('getgame'), { appid: 43 });
  assert.equal(steam.embed.url, 'https://hub.example.org/games/43');
  assert.equal(steam.embed.fields.find(field => field.name.includes('App ID')).value, '43');
});

test('long configured platform groups are escaped and stay within the game embed budget', async () => {
  const platforms = ['Arcade *Deluxe*', ...Array(100).fill('Portable console')];
  const game = { ...lookup, availability: { platforms, stores: ['Steam'] }, name: 'X'.repeat(300),
    shortDescription: 'a'.repeat(5000), ownedBy: { steamId: Array(120).fill('owner') } };
  mockApi(() => Response.json({ game }));
  const { embed } = await run(get('getgame'), { appid: 42 });
  const labels = embed.fields.find(field => field.name.includes('Platforms')).value;
  assert.ok(labels.startsWith('Arcade \\*Deluxe\\*'));
  assert.equal(labels.length, 256);
  assert.ok(labels.endsWith('...'));
  assert.ok(embed.fields.reduce((sum, field) => sum + field.name.length + field.value.length,
    embed.title.length + embed.description.length + embed.footer.text.length) <= 6000);
});

test('game embeds follow resolved labels and listings even when a configured list is empty', async () => {
  const game = { ...lookup, librarySource: 'Xbox', storefronts: [{ name: 'Legacy', url: 'https://example.org/old' }],
    listings: [
      { store: { storeId: 'custom', name: 'Configured', url: 'https://example.org/1' } },
      { store: { storeId: 'steam', name: 'Renamed', url: 'https://store.steampowered.com/app/42' } },
      { store: { storeId: 'custom', name: 'Duplicate', url: 'https://example.org/2' } },
    ] };
  const platformLabels = ['New system'];
  mockApi(() => Response.json({ game, platformLabels }));
  for (const command of ['getgame', 'randomgame']) {
    const { embed } = await run(get(command), { appid: 42 });
    assert.equal(embed.fields.find(field => field.name.includes('Platforms')).value, 'New system');
    const links = embed.fields.at(-1).value;
    assert.match(links, /Configured.*Renamed/);
    assert.doesNotMatch(links, /Legacy|Duplicate|Steam|Xbox/);
  }
  game.listings = [];
  platformLabels.length = 0;
  const { embed } = await run(get('randomgame'));
  assert.equal(embed.fields.find(field => field.name.includes('Platforms')).value, 'Unknown');
  assert.ok(embed.fields.every(field => field.name !== 'Storefronts'));
});

test('game embeds keep public base paths, bound storefront links, and omit unsafe or duplicate links', async t => {
  const { env } = await import('../dist/config.js');
  const original = env.NERDHUB_PUBLIC_URL;
  t.after(() => { env.NERDHUB_PUBLIC_URL = original; });
  env.NERDHUB_PUBLIC_URL = 'https://hub.example.org/club///';
  const game = {
    ...lookup,
    shortDescription: 'd'.repeat(5000),
    listings: undefined,
    headerImage: '/api/Games/by-id/123/cover',
    storefronts: [
      { name: 'Steam', url: 'https://store.steampowered.com/app/42', priority: 0 },
      { name: 'Steam', url: 'https://example.org/duplicate', priority: 0 },
      { name: 'GOG', url: 'https://www.gog.com/game/moonbase', priority: 2 },
      { name: 'Broken', url: 'javascript:alert(1)', priority: 3 },
      { name: 'Bad credentials', url: 'https://private:secret@example.org/', priority: 4 },
      { name: 'Unknown', url: null, priority: 5 },
    ],
    usPrices: { offers: [
      { store: { name: 'Epic', url: 'https://store.epicgames.com/moonbase', priority: 1 } },
      { store: { name: 'Expired', url: 'https://example.org/old', priority: 9 }, expiry: '2022-01-01T00:00:00Z' },
      ...Array.from({ length: 50 }, (_, i) => ({ store: { name: 'Store ' + i, url: 'https://example.org/game/' + i, priority: 10 } })),
    ] },
  };
  mockApi(() => Response.json({ game, ownerLabels: {} }));
  for (const name of ['randomgame', 'getgame']) {
    const { embed } = await run(get(name), { appid: 42 });
    assert.equal(embed.url, 'https://hub.example.org/club/games/42');
    assert.equal(embed.image.url, 'https://hub.example.org/club/api/Games/by-id/123/cover');
    const links = embed.fields.at(-1).value;
    assert.match(links, /Steam.*Epic.*GOG/);
    assert.doesNotMatch(links, /duplicate|Broken|private|Unknown|Expired|javascript/);
    assert.ok(links.length <= 1024 && links.endsWith(')'));
    assert.ok(embed.fields.reduce((sum, f) => sum + f.name.length + f.value.length,
      embed.title.length + embed.description.length + embed.footer.text.length) <= 6000);
  }
});

test('game and readiness fallback never expose the internal service URL or raw connection errors', async t => {
  const { env } = await import('../dist/config.js');
  const original = env.NERDHUB_PUBLIC_URL;
  t.after(() => { env.NERDHUB_PUBLIC_URL = original; });
  env.NERDHUB_PUBLIC_URL = '';
  mockApi(request => {
    if (request.url.endsWith('/ready')) throw new Error('connection failed to https://nerdhub.invalid/private');
    return Response.json({ game: lookup, ownerLabels: {} });
  });
  assert.equal((await run(get('randomgame'))).embed.url, 'https://store.steampowered.com/app/42');
  const { embed } = await run(get('check-health'));
  assert.match(embed.title, /Unhealthy/);
  assert.equal(embed.fields[0].value, 'Not configured');
  assert.doesNotMatch(JSON.stringify(embed), /nerdhub.invalid|private|API_URL_INTERNAL/);
});

test('sharedgame validation, no results, and backend failures stay ephemeral', async () => {
  const outcomes = [
    Response.json({ games: [], users: [], unresolved: ['A', 'B'], partySize: 2, total: 0 }),
    Response.json({ games: [], users: [{ steamId: '42' }], unresolved: ['B'], partySize: 2, total: 0 }),
    fail(503),
  ];
  const fetch = mockApi(() => outcomes.shift());
  for (const input of [{}, { users: 'A' }, { users: 'A,B' }, { users: 'A,B' }, { users: 'A,B' }]) {
    const { calls } = await run(get('sharedgame'), input);
    assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
    assert.deepEqual(calls.map(call => call.type), ['defer', 'edit']);
  }
  assert.equal(fetch.mock.callCount(), 3);
});

test('sharedgame keeps a denied source, timeout and partial voice move private', async () => {
  const hidden = voiceSplitFixture(4);
  hidden.source.permissionsFor = member => ({ has: () => member.id !== 'bot' });
  const denied = await runVoiceSplit(hidden, { mode: 'teams' }, []);
  assert.match(denied.calls.at(-1).value, /I need View Channel/);

  const timeout = await runVoiceSplit(voiceSplitFixture(4), { mode: 'teams' }, []);
  assert.match(timeout.calls.at(-1).value.content, /expired/);

  const partial = voiceSplitFixture(4);
  partial.source.members.get('1').voice.setChannel = async () => { throw new Error('Refused'); };
  const failed = await runVoiceSplit(partial, { mode: 'teams' }, [{ customId: 'sharedgame:move' }]);
  assert.match(failed.calls.at(-1).value.content, /Moved 3.*Couldn’t move 1/);
  for (const { calls } of [denied, timeout, failed]) {
    assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
    assert.ok(!calls.some(call => call.type === 'followUp'));
  }
});

test('sharedgame publishes one public result after resolving its private defer and removes the placeholder', async () => {
  const source = voiceSplitFixture(4).source;
  const { calls, interaction } = mockInteraction({ channel: source, mode: 'teams', blacklist: 'Spectator' });
  await get('sharedgame').execute(interaction);
  assert.deepEqual(calls.map(call => call.type), ['defer', 'edit', 'followUp']);
  assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
  assert.equal(calls.at(-1).value.flags, undefined);
  assert.deepEqual(calls.at(-1).value.allowedMentions, { parse: [] });
  assert.equal(interaction.deleted, true);
});

test('sharedgame keeps the result private when Discord rejects the public follow-up', async () => {
  const source = voiceSplitFixture(4).source;
  const post = mock.fn(async () => { throw new Error('Discord refused the public message'); });
  const { calls, interaction } = mockInteraction({ channel: source, mode: 'teams' }, { followUp: post });
  await get('sharedgame').execute(interaction);
  assert.equal(post.mock.callCount(), 1);
  assert.equal(calls[0].value.flags, MessageFlags.Ephemeral);
  assert.deepEqual(calls.map(call => call.type), ['defer', 'edit', 'edit']);
  assert.match(calls.at(-1).value.content, /Could not post/);
  assert.equal(calls.at(-1).value.embeds.length, 1);
  assert.ok(!interaction.deleted);
});

test('mod-only recommendations use the API mode, keep the purchase default at zero and label setup', async () => {
  mockApi(async request => {
    assert.deepEqual(await request.json(), {
      participants: ['Alice', 'Bob'], discordIds: false, limit: 10, maxBuyers: 0,
      mods: 'only', allowUnknown: true, store: 'Steam',
    });
    return Response.json({
      games: [{
        name: 'Solo Orbit', buyersNeeded: 0, ownerSteamIds: ['1', '2'], compatibilityUnknown: true,
        mode: { minPlayers: 2, maxPlayers: 2, connection: 'online', stores: ['Steam', 'GOG'],
          mod: { minPlayers: 2, maxPlayers: 2, name: 'Twins', version: '2.3', allPlayers: true, setupUrl: 'https://example.test/setup' } },
      }],
      users: [{ steamId: '1', username: 'Alice' }, { steamId: '2', username: 'Bob' }], unresolved: [], partySize: 2, total: 1,
    });
  });
  const { embed } = await run(get('sharedgame'), { users: 'Alice,Bob', mods: 'only', compatibility: 'unknown', store: 'Steam' });
  assert.match(embed.description, /No purchase needed.*Mod required for all players.*Twins 2.3/);
  assert.match(embed.description, /https:\/\/example.test\/setup.*Cross-play unverified/);
});

test('shortlists default to private, require an explicit channel option and omit unsafe setup URLs', async () => {
  const extra = { guild: { id: '501' } };
  mockApi(request => {
    assert.equal(new URL(request.url).pathname, '/api/party/shortlists');
    return Response.json({ players: 3, items: [{ name: 'Tripod', gameId: 'x', note: 'Host installs', setupUrl: 'javascript:bad' }] });
  });
  const preview = await run(get('shortlist'), {}, extra);
  assert.equal(preview.calls[0].value.flags, MessageFlags.Ephemeral);
  assert.match(preview.embed.fields[0].value, /Host installs/);
  assert.doesNotMatch(preview.embed.fields[0].value, /javascript|Setup/);
  const published = await run(get('shortlist'), { visibility: 'channel' }, extra);
  assert.deepEqual(published.calls[0].value, {});
  assert.deepEqual(published.reply.allowedMentions.parse, []);
});

test('private quote discovery requests and presents only the invoking guild', async () => {
  const row = { id: 'a', quotedPersons: ['Alex'], guildId: '123', messageId: '99', channelId: '88', quoteText: 'Here' };
  mockApi(request => {
    const url = new URL(request.url);
    assert.equal(url.pathname, '/api/Quotes/page');
    assert.equal(url.searchParams.get('guildId'), '123');
    assert.equal(url.searchParams.get('search'), 'Alex & Sam');
    return Response.json({ items: [row, { ...row, guildId: '456', quoteText: 'Elsewhere' }], total: 2 });
  });
  const result = await run(get('find-quote'), { search: 'Alex & Sam' }, { guild: { id: '123' } });
  assert.equal(result.calls[0].value.flags, MessageFlags.Ephemeral);
  assert.equal(result.embed.fields.length, 1);
  assert.match(result.embed.fields[0].value, /channels\/123\/88\/99/);
  assert.doesNotMatch(JSON.stringify(result.embed), /Elsewhere/);
  assert.ok(result.embed.fields[0].value.includes("quotes?quote=a"));
});

test('unverified shared games warn about unknown modes without inventing capacity', async () => {
  mockApi(async request => {
    const body = await request.json();
    assert.equal(body.includeUnverified, true);
    return Response.json({
      games: [{ name: 'Night Shift', mode: { unverified: true, stores: ['Steam'] } }],
      users: [{ steamId: '1', username: 'Alice' }, { steamId: '2', username: 'Bob' }],
      unresolved: [], partySize: 2, total: 1,
    });
  });
  const { embed } = await run(get('sharedgame'), { users: 'Alice,Bob', unverified: 'include' });
  assert.match(embed.description, /Unverified games/);
  assert.match(embed.description, /Night Shift.*Check multiplayer and group size/);
  assert.doesNotMatch(embed.description, /null|undefined|No purchase needed/);
});
