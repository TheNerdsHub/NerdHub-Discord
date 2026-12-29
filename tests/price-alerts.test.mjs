import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { mockApi, fail } from './support.mjs';

const { env } = await import('../dist/config.js');
const { logger } = await import('../dist/utils/logger.js');
const { default: ready } = await import('../dist/events/ready.js');
const { priceAlertDigest } = await import('../dist/lib/price-alert-digest.js');
const { deliverPriceAlerts, startPriceAlerts } = await import('../dist/services/priceAlerts.js');

const fixture = { ...env };
const base = '/api/wishlist-deals/alerts/discord';
const alert = {
  appId: 42, name: 'Orbit', store: 'Steam', amount: 249, currency: 'USD', country: 'us', expiry: null,
};
const claim = {
  token: 'a'.repeat(32), nonce: 'b'.repeat(24), discordId: '18446744073709551615', alerts: [alert],
};
const client = (send = async () => {}) => ({
  isReady: () => true, users: { send: mock.fn(send) }, channels: { send: mock.fn() }, user: { tag: 'fixture bot' },
});

function script(...responses) {
  const calls = [];
  mockApi(async request => {
    const body = request.body ? await request.json() : null;
    calls.push([request.method, new URL(request.url).pathname, request.redirect, body]);
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  return calls;
}
const take = ['POST', base + '/claim', 'error', null];
const done = outcome => ['POST', base + '/complete', 'error', { token: claim.token, outcome }];

afterEach(() => {
  Object.assign(env, fixture);
  mock.restoreAll();
});

test('the bot needs its own API credential, an active connection and an eligible claim', async () => {
  const bot = client();
  const calls = script(fail(204));
  env.NERDHUB_API_TOKEN = undefined;
  assert.equal(startPriceAlerts(bot), undefined);
  await deliverPriceAlerts(bot);
  env.NERDHUB_API_TOKEN = fixture.NERDHUB_API_TOKEN;
  await deliverPriceAlerts({ ...bot, isReady: () => false });
  assert.deepEqual(calls, []);
  await deliverPriceAlerts(bot);
  assert.deepEqual(calls, [take]);
  assert.equal(bot.users.send.mock.callCount(), 0);
  assert.equal(bot.channels.send.mock.callCount(), 0);
});

test('one claim sends one private digest with an enforced nonce to the exact linked ID', async () => {
  env.NERDHUB_PUBLIC_URL = 'https://hub.example.org/club/';
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const calls = script(Response.json({ ...claim, alerts: [
    { ...alert, expiry },
    { ...alert, name: 'Sunrise', currency: 'JPY', country: 'jp', amount: 10305, expiry: undefined },
    { ...alert, name: 'Nightfall', amount: 0 },
    { ...alert, name: 'Yesterday', expiry: '2000-01-01T00:00:00Z' },
  ] }), fail(204), fail(204));
  const bot = client();
  await deliverPriceAlerts(bot);
  assert.deepEqual(calls, [take, done('sent'), take]);
  assert.equal(bot.users.send.mock.callCount(), 1);
  assert.equal(bot.channels.send.mock.callCount(), 0);
  const [id, { content, ...options }] = bot.users.send.mock.calls[0].arguments;
  assert.equal(id, claim.discordId);
  assert.deepEqual(options, { nonce: claim.nonce, enforceNonce: true, allowedMentions: { parse: [] } });
  assert.match(content, /3 price targets met/);
  assert.match(content, /Orbit.*2\.49 USD.*Steam \(US\)/);
  assert.ok(content.includes('Ends <t:' + Math.floor(Date.parse(expiry) / 1000) + ':R>'));
  assert.match(content, /Sunrise.*103\.05 JPY.*\(JP\)/);
  assert.match(content, /Nightfall.*Free/);
  assert.doesNotMatch(content, /Yesterday/);
  assert.match(content, /Turn off Discord DMs in Wishlists → \[Price Alerts\]/);
  assert.ok(content.includes('<https://hub.example.org/club/wishlists?view=alerts>'));
  for (const privateValue of [claim.nonce, claim.token, claim.discordId, env.API_URL_INTERNAL]) {
    assert.equal(content.includes(privateValue), false);
  }
});

test('a digest bounds long non-ASCII titles and suppresses mentions, Markdown and unrelated URLs', () => {
  const name = '@everyone\n<@123> \u202e[here](https://evil.invalid) **Night** ' + '𐐀'.repeat(500);
  const store = 'discord.gg/invite @here [link] www.untrusted.example ' + '名'.repeat(200);
  const content = priceAlertDigest(Array.from({ length: 50 }, () => ({ ...alert, name, store })));
  assert.ok(content.length <= 2000 && content.isWellFormed());
  assert.match(content, /50 price targets met/);
  assert.match(content, /… and \d+ more in Wishlists/);
  assert.match(content, /Turn off Discord DMs/);
  assert.doesNotMatch(content, /@|evil|untrusted|discord\.gg|\u202e|\*\*Night\*\*|\[here\]/);
  assert.deepEqual(content.match(/https?:\/\/[^>]+/g), ['https://hub.example.org/wishlists?view=alerts']);
});

test('missing or oversized public URLs give plain directions and never use the private API address', () => {
  for (const url of ['', undefined, 'https://example.org/' + '語'.repeat(350)]) {
    env.NERDHUB_PUBLIC_URL = url;
    const content = priceAlertDigest([alert]);
    assert.match(content, /1 price target met/);
    assert.match(content, /Turn off Discord DMs in Wishlists → Price Alerts\./);
    assert.doesNotMatch(content, /https?:|nerdhub\.invalid/);
  }
});

for (const [code, outcome] of [
  [50007, 'blocked'], [50278, 'blocked'], [10013, 'blocked'], [50013, 'retry'], [429, 'retry'], ['ETIMEDOUT', 'retry'],
]) {
  test(`Discord failure ${code} reports ${outcome} and stops taking claims`, async () => {
    const calls = script(Response.json(claim), fail(204));
    const bot = client(async () => { throw Object.assign(new Error('Private Discord error'), { code }); });
    const logs = mock.method(logger, 'warn', () => {});
    await deliverPriceAlerts(bot);
    assert.deepEqual(calls, [take, done(outcome)]);
    assert.equal(bot.users.send.mock.callCount(), 1);
    assert.equal(bot.channels.send.mock.callCount(), 0);
    assert.equal(logs.mock.callCount(), 0);
  });
}

test('invalid recipients, disallowed prices, stale offers and invalid nonces cannot cause a DM', async () => {
  const bot = client();
  for (const invalid of [
    { discordId: 123 }, { discordId: '0' }, { discordId: '18446744073709551616' }, { discordId: '1@example.org' },
    { nonce: 'wrong' }, { alerts: [] }, { alerts: Array(51).fill(alert) }, { alerts: [{ ...alert, amount: -1 }] },
    { alerts: [{ ...alert, amount: 1.2 }] }, { alerts: [{ ...alert, currency: 'USD<@3>' }] },
    { alerts: [{ ...alert, expiry: 'invalid' }] }, { alerts: [{ ...alert, expiry: '2000-01-01T00:00:00Z' }] },
  ]) {
    const calls = script(Response.json({ ...claim, ...invalid }), fail(204));
    await deliverPriceAlerts(bot);
    assert.deepEqual(calls, [take, done('retry')]);
    mock.restoreAll();
  }
  const calls = script(Response.json({ ...claim, token: 'invalid' }));
  await deliverPriceAlerts(bot);
  assert.deepEqual(calls, [take]);
  assert.equal(bot.users.send.mock.callCount(), 0);
});

test('loss of readiness during a claim defers the lease before sending', async () => {
  const calls = script(Response.json(claim), fail(204));
  const bot = client();
  let ready = true;
  bot.isReady = () => { const previous = ready; ready = false; return previous; };
  await deliverPriceAlerts(bot);
  assert.deepEqual(calls, [take, done('retry')]);
  assert.equal(bot.users.send.mock.callCount(), 0);
});

test('stale acknowledgements and API errors stop delivery without replay or private logs', async () => {
  const bot = client();
  const logs = mock.method(logger, 'warn', () => {});
  const failure = new Error('Sensitive claim and credential data');
  const calls = script(fail(401), failure, Response.json(claim), fail(409), Response.json(claim), failure);
  for (let i = 0; i < 4; i++) await deliverPriceAlerts(bot);
  assert.deepEqual(calls, [take, take, take, done('sent'), take, done('sent')]);
  assert.equal(bot.users.send.mock.callCount(), 2);
  assert.equal(logs.mock.callCount(), 3);
  for (const call of logs.mock.calls) assert.deepEqual(call.arguments, ['Could not finish the NerdHub price alert check']);
});

test('each check handles five digests at most, completing each before claiming the next', async () => {
  const actions = [];
  let id = 0;
  mockApi(async request => {
    if (request.url.endsWith('/claim')) {
      actions.push('claim');
      return Response.json({ ...claim, discordId: String(++id), nonce: String(id).repeat(24) });
    }
    actions.push((await request.json()).outcome);
    return fail(204);
  });
  await deliverPriceAlerts(client(async recipient => { actions.push('dm ' + recipient); }));
  assert.deepEqual(actions, [1, 2, 3, 4, 5].flatMap(id => ['claim', 'dm ' + id, 'sent']));
});

test('ready waits a minute and skips overlapping ticks while a DM is in flight', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const pending = Promise.withResolvers();
  const bot = client(() => pending.promise);
  const calls = script(Response.json(claim), fail(204), fail(204), fail(204));
  ready.execute(bot);
  t.mock.timers.tick(59999);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls, [take]);
  assert.equal(bot.users.send.mock.callCount(), 1);
  t.mock.timers.tick(180000);
  assert.deepEqual(calls, [take]);
  pending.resolve();
  await setImmediate();
  assert.deepEqual(calls, [take, done('sent'), take]);
  t.mock.timers.tick(60000);
  await setImmediate();
  assert.deepEqual(calls, [take, done('sent'), take, take]);
});
