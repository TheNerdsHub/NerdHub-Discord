import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { ChannelType, Collection } from 'discord.js';
import { fail, mockApi, run } from './support.mjs';

const { default: event } = await import('../dist/events/messageCreate.js');
const { default: setChannel } = await import('../dist/commands/quotes/setQuoteChannel.js');
const { default: quoteStatus } = await import('../dist/commands/quotes/quoteStatus.js');

afterEach(() => mock.restoreAll());

function fixture(content, guildId, overrides = {}) {
  const reactions = [];
  const channel = { id: '42', name: 'chatter', type: ChannelType.GuildText, parent: { id: '10' },
    isTextBased: () => true, isDMBased: () => false };
  return {
    reactions,
    message: { id: '9007199254740995', content, guild: { id: guildId }, channel, channelId: channel.id,
      author: { bot: false, id: '9007199254740993', displayName: '', username: 'login' },
      createdAt: new Date('2024-02-29T15:00:00Z'), async react(emoji) { reactions.push(emoji); }, ...overrides },
  };
}

test('message event skips DMs, bots, ordinary messages and incomplete or whitespace-only quotes', async () => {
  const fetch = mockApi(() => { throw new Error('Unexpected HTTP call'); });
  const inputs = [
    fixture('"hello" - Someone', 'ignore', { guild: null }),
    fixture('"hello" - Someone', 'ignore', { author: { bot: true } }),
    fixture('regular conversation', 'ignore'),
    fixture('Alice: "one complete"\nBob: "missing end', 'ignore'),
    fixture('"    " - Alice', 'ignore'),
  ];
  for (const { message, reactions } of inputs) {
    await event.execute(message);
    assert.deepEqual(reactions, []);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('message event records a Unicode multiline conversation, deduplicates people and respects category/text channel scope', async () => {
  const quoted = fixture('Alice: "first"\n\nBob: "雪 ❄"\nAlice: "again"', 'category');
  let posted;
  const fetch = mockApi(async request => {
    if (request.method === 'GET') return Response.json({ categoryId: '10', categoryName: 'Archive', channelType: 'category' });
    posted = await request.json();
    return Response.json({}, { status: 201 });
  });
  await event.execute({ ...quoted.message, channel: { ...quoted.message.channel, parent: { id: '99' } } });
  await event.execute({ ...quoted.message, channel: { ...quoted.message.channel, type: ChannelType.PublicThread } });
  assert.deepEqual(quoted.reactions, []);
  await event.execute(quoted.message);
  assert.deepEqual(quoted.reactions, ['\u{1f4dd}']);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(posted, {
    quoteText: 'Alice: "first"\nBob: "雪 ❄"\nAlice: "again"', quotedPersons: ['Alice', 'Bob'],
    submitter: 'login', discordUserId: '9007199254740993', channelId: '42', channelName: 'chatter',
    guildId: 'category', messageId: '9007199254740995', timestamp: '2024-02-29T15:00:00.000Z',
  });
});

test('monitoring coalesces concurrent config reads and refreshes misses after expiry', async () => {
  const clock = mock.method(Date, 'now', () => 50_000);
  const fixtureMessage = fixture('"one" - Alice', 'ttl');
  let lookups = 0;
  let release;
  const fetch = mockApi(request => {
    if (request.method === 'POST') return Response.json({});
    lookups++;
    if (lookups === 1) return new Promise(resolve => { release = resolve; });
    return Response.json({ categoryId: '42', categoryName: '#chatter' });
  });
  const pending = Promise.all([event.execute(fixtureMessage.message), event.execute(fixtureMessage.message)]);
  assert.equal(lookups, 1);
  release(fail(404));
  await pending;
  clock.mock.mockImplementation(() => 109_999);
  await event.execute(fixtureMessage.message);
  assert.equal(fetch.mock.callCount(), 1);
  clock.mock.mockImplementation(() => 110_000);
  await event.execute(fixtureMessage.message);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(fixtureMessage.reactions.length, 1);
});

test('monitoring errors can recover immediately and failed quote writes never add a reaction', async () => {
  const { message, reactions } = fixture('"test" - Bob', 'failed-config');
  let attempt = 0;
  const fetch = mockApi(request => {
    if (request.method === 'GET') return ++attempt === 1 ? fail(503) :
      Response.json({ categoryId: '42', categoryName: '#chatter' });
    return fail(500);
  });
  await event.execute(message);
  assert.equal(fetch.mock.callCount(), 5);
  assert.deepEqual(reactions, []);
});

test('saving configuration invalidates the capture cache and quote status describes legacy category data', async () => {
  const { reactions, message } = fixture('"quote" - Bob', 'changed-config');
  const child = { id: '42', name: 'chatter', type: ChannelType.GuildText };
  const category = { id: '10', name: 'Archive', type: ChannelType.GuildCategory,
    children: { cache: new Collection([[child.id, child]]) } };
  const guild = { id: 'changed-config', channels: { cache: new Collection([[category.id, category]]) } };
  let enabled = false;
  mockApi(request => {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET') {
      return enabled ? Response.json({ categoryId: '10', categoryName: 'Archive', updatedAt: '2024-01-01' }) : fail(404);
    }
    if (path === '/api/QuoteCategories') enabled = true;
    return Response.json({});
  });
  await event.execute(message);
  assert.equal(reactions.length, 0);
  await run(setChannel, { channel: category }, { guild, memberPermissions: { has: flag => flag === 8n } });
  await event.execute(message);
  assert.equal(reactions.length, 1);
  assert.match((await run(quoteStatus, {}, { guild, memberPermissions: { has: flag => flag === 8n } })).embed.description, /Category Mode.*#chatter/s);
});

test('lost response retries the same message and a rejected reaction never retries the write', async () => {
  const receipts = new Set();
  let reactions = 0;
  const { message } = fixture('"hello" - Someone', '172', {
    async react() { reactions++; throw new Error('Missing reaction permission'); },
  });
  const fetch = mockApi(async request => {
    if (request.method === 'GET') return Response.json({ categoryId: '42', categoryName: '#chatter' });
    const capture = await request.json();
    if (!receipts.has(capture.messageId)) {
      receipts.add(capture.messageId);
      throw new Error('Response lost');
    }
    return Response.json(capture);
  });
  await event.execute(message);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(receipts.size, 1);
  assert.equal(reactions, 1);
});

test('config commands require administrator permission at execution and reject delegated access', async () => {
  const fetch = mockApi(() => fail(403));
  for (const command of [setChannel, quoteStatus]) {
    const outcome = await run(command, {}, { guild: { id: '42' }, memberPermissions: { has: () => false } });
    assert.match(outcome.reply, /administrators/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
