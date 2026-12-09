import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { ChannelType, Collection } from 'discord.js';
import { fail, mockApi, run } from './support.mjs';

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
    'check-health', 'getgame', 'link-steam', 'ping', 'quote-of-the-day', 'quote-status', 'random-quote',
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

test('sharedgame uses the current voice channel, removes bots and blacklist matches, and names unresolved users', async () => {
  const voice = { type: ChannelType.GuildVoice, name: 'Lounge', members: new Map([
    ['1', member('Alice')], ['2', member('Bob')], ['3', member('Chris')],
    ['4', member('Excluded display', { globalName: 'Someone to Skip' })], ['5', member('Bot', { bot: true })],
  ]) };
  mockApi(async request => {
    assert.deepEqual(await request.json(), { participants: ['1', '2', '3'], discordIds: true, limit: 1 });
    return Response.json({ games: [{ name: 'Moonbase', isFree: true, metacritic: { score: 93 } }],
      users: [{ discordId: '1' }, { discordId: '2' }], unresolved: ['3'], total: 5 });
  });
  const { calls, embed } = await run(get('sharedgame'), { blacklist: ' , SKIP ', limit: 1 }, { member: { voice: { channel: voice } } });
  assert.match(calls.find(call => call.type === 'followUp').value.content, /Chris/);
  assert.match(embed.title, /Lounge/);
  assert.match(embed.description, /Excluded display/);
  assert.match(embed.description, /Moonbase.*93\/100.*Free/);
  assert.match(embed.footer.text, /Showing 1 of 5/);
  assert.match(embed.fields[0].value, /first 1 games/);
});

test('sharedgame handles manual input, no voice or users, ambiguous accounts, no common games, and server errors', async () => {
  const outcomes = [
    Response.json({ games: [], users: [{ username: 'Alice' }], unresolved: ['Bob'], total: 0 }),
    Response.json({ games: [], users: [{ username: 'Alice' }, { username: 'Bob' }], unresolved: [], total: 0 }),
    fail(503),
  ];
  const fetch = mockApi(async request => {
    assert.deepEqual(await request.json(), { participants: ['Alice', 'Bob'], discordIds: false, limit: 10 });
    return outcomes.shift();
  });
  assert.match((await run(get('sharedgame'))).reply, /Select a voice channel/);
  assert.match((await run(get('sharedgame'), { users: ' Alice, , ' })).reply, /at least two people/);
  assert.equal(fetch.mock.callCount(), 0);
  const options = { users: ' Alice, , Bob ' };
  assert.match((await run(get('sharedgame'), options)).reply, /Unlinked or ambiguous: Bob/);
  assert.match((await run(get('sharedgame'), options)).reply, /No shared games.*Alice, Bob/);
  assert.match((await run(get('sharedgame'), options)).reply, /error occurred/);
});

for (const [name, suffix] of [['random-quote', 'random'], ['quote-of-the-day', 'daily']]) {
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

test('link-steam rejects invalid fields and preserves a 17-digit ID, nickname and Discord identity', async () => {
  const steamid = '76561198000000001';
  const outcomes = [fail(409), new Response('invalid link', { status: 400 }), Response.json({}), new Error('fetch failed')];
  const fetch = mockApi(async request => {
    assert.deepEqual(await request.json(), { steamId: steamid, username: 'Valid gamer', nickname: 'Fixture',
      discordId: '9007199254740993' });
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  assert.match((await run(get('link-steam'), { steamid: '１２３', username: 'Gamer' })).embed.title, /Invalid Steam ID/);
  assert.match((await run(get('link-steam'), { steamid, username: 'x' })).embed.title, /Invalid Username/);
  assert.equal(fetch.mock.callCount(), 0);
  const input = { steamid, username: 'Valid gamer', nickname: 'Fixture' };
  assert.match((await run(get('link-steam'), input)).reply, /already linked/);
  assert.match((await run(get('link-steam'), input)).embed.description, /invalid link/);
  assert.match((await run(get('link-steam'), input)).embed.description, new RegExp(steamid));
  assert.match((await run(get('link-steam'), input)).embed.title, /Connection Error/);
});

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
