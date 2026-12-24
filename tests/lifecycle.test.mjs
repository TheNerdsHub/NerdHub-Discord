import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, mock, test } from 'node:test';
import { Events, GatewayIntentBits } from 'discord.js';
import { mockApi, mockInteraction } from './support.mjs';

const { createClient } = await import('../dist/client.js');
const { loadEvents } = await import('../dist/handlers/eventLoader.js');
const { default: interactionEvent } = await import('../dist/events/interactionCreate.js');
const { apiFetch } = await import('../dist/lib/api.js');
const { gamePrice } = await import('../dist/lib/game-price.js');
const { createVersionServer } = await import('../dist/version-server.js');

afterEach(() => mock.restoreAll());

test('the internal version endpoint returns the deployed build', async t => {
  const server = createVersionServer('v2024.01.01.000000').listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(base + '/version');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { version: 'v2024.01.01.000000' });
  assert.equal((await fetch(base + '/version', { method: 'POST' })).status, 404);
});

test('client has the gateway intents needed for channels, membership and quote content', async () => {
  const client = createClient();
  assert.ok(client.options.intents.has([
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent,
  ]));
  const builtInEvents = client.eventNames();
  await loadEvents(client);
  assert.deepEqual(client.eventNames().filter(event => !builtInEvents.includes(event)).sort(),
    [Events.ClientReady, Events.InteractionCreate, Events.MessageCreate].sort());
  client.emit(Events.ClientReady, { user: { tag: 'NerdHub Test' } });
  assert.equal(client.listenerCount(Events.ClientReady), 0);
  assert.equal(client.listenerCount(Events.MessageCreate), 1);
  assert.equal(client.listenerCount(Events.InteractionCreate), 1);
  await client.destroy();
});

function slash(command, { id = 'first', chat = true, exists = true, name = 'example', deferred = false } = {}) {
  return mockInteraction({}, { isAutocomplete: () => false, isChatInputCommand: () => chat, commandName: name, deferred,
    user: { id }, client: { commands: new Map(exists ? [[name, command]] : []) } });
}

test('dispatcher ignores unrelated or unknown interactions and applies cooldown per user and command', async () => {
  const execute = mock.fn();
  const command = { execute, cooldown: 10 };
  const clock = mock.method(Date, 'now', () => 10_000);
  for (const options of [{ chat: false }, { exists: false }]) {
    const { calls, interaction } = slash(command, options);
    await interactionEvent.execute(interaction);
    assert.deepEqual(calls, []);
  }
  const first = slash(command);
  await interactionEvent.execute(first.interaction);
  clock.mock.mockImplementation(() => 10_100);
  const repeat = slash(command);
  await interactionEvent.execute(repeat.interaction);
  assert.deepEqual(repeat.calls, [{ type: 'reply', value: { content: 'Please wait 10 second(s) before using this command again.', flags: 64 } }]);
  await interactionEvent.execute(slash(command, { id: 'someone else' }).interaction);
  await interactionEvent.execute(slash(command, { name: 'another command' }).interaction);
  clock.mock.mockImplementation(() => 20_000);
  await interactionEvent.execute(slash(command).interaction);
  assert.equal(execute.mock.callCount(), 4);
});

test('dispatcher replies privately on failure, following up after acknowledgement', async () => {
  for (const deferred of [false, true]) {
    const { calls, interaction } = slash({ execute: () => Promise.reject(new Error('test failure')) }, { deferred });
    await interactionEvent.execute(interaction);
    assert.equal(calls[0].type, deferred ? 'followUp' : 'reply');
    assert.equal(calls[0].value.flags, 64);
    assert.match(calls[0].value.content, /error while executing/);
  }
});

test('API client trims the root, preserves custom headers and uses the caller AbortSignal when supplied', async () => {
  const fetch = mockApi(async request => {
    assert.equal(new URL(request.url).pathname, '/api/test');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('x-example'), 'fixture');
    assert.deepEqual(await request.json(), { id: '9007199254740993' });
    return Response.json({ ok: true });
  });
  const { signal } = new AbortController();
  const response = await apiFetch('/api/test', {
    method: 'POST', headers: { 'X-Example': 'fixture' }, signal, body: JSON.stringify({ id: '9007199254740993' }),
  });
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(fetch.mock.calls[0].arguments[1].signal, signal);
});

test('price labels cover priced, free, stale, failed, unavailable and legacy data', () => {
  const amount = { finalFormatted: 'CA$19.99' };
  for (const [status, overview, free, expected] of [
    ['priced', amount, false, 'CA$19.99'], ['priced', null, false, 'Price unavailable'],
    ['free', amount, false, 'Free'], ['stale', amount, false, 'CA$19.99 (last known)'],
    ['stale', null, false, 'Price unavailable'], ['failed', amount, true, 'Price unavailable'],
    ['unavailable', amount, true, 'Unavailable'], [null, amount, true, 'Free'],
    [null, amount, false, 'CA$19.99 (unverified)'], [null, null, false, 'N/A'],
  ]) {
    assert.equal(gamePrice({ priceObservation: status && { status }, priceOverview: overview, isFree: free }), expected);
  }
});

test('invalid startup configuration exits before connecting', () => {
  const result = spawnSync(process.execPath, ['dist/index.js'], {
    encoding: 'utf8',
    env: { ...process.env, DISCORD_BOT_TOKEN: '', API_URL_INTERNAL: 'not-a-url' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DISCORD_BOT_TOKEN/);
  assert.match(result.stderr, /API_URL_INTERNAL/);
});

for (const script of ['deploy', 'delete']) {
  for (const [guild, suffix] of [[[], '/applications/100/commands'], [['200'], '/applications/100/guilds/200/commands']]) {
    test(`${script} command CLI uses the ${guild.length ? 'guild' : 'global'} Discord route with the expected body`, () => {
      const result = spawnSync(process.execPath,
        ['--import', './tests/mock-discord-rest.mjs', `dist/${script}-commands.js`, '100', ...guild],
        { encoding: 'utf8', env: process.env, timeout: 10_000 });
      assert.equal(result.status, 0, result.stderr || result.error?.message);
      const [route, body] = JSON.parse(result.stdout);
      assert.equal(route, suffix);
      if (script === 'delete') assert.deepEqual(body, []);
      else {
        assert.equal(body.length, 12);
        assert.ok(body.some(command => command.name === 'shortlist'));
        assert.ok(body.some(command => command.name === 'find-quote'));
        assert.ok(body.some(command => command.name === 'set-quote-channel'));
      }
    });
  }
}
