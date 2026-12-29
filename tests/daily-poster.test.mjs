import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { fail, mockApi, run } from './support.mjs';

const { default: command } = await import('../dist/commands/quotes/quoteOfTheDay.js');
const version = 'a'.repeat(64);
const text = 'Alex: "Did we save?"\nJo: "I saved the screenshot."';
const body = { quoteText: text, quotedPersons: ['Alex', 'Jo'], submitter: 'Scout', timestamp: '2026-01-02' };
const guild = { id: '98765432109876543' };
const allowed = { guild, appPermissions: new PermissionsBitField(PermissionFlagsBits.AttachFiles) };
const header = 'X-NerdHub-Poster';
const quote = () => Response.json(body, { headers: { [header]: version } });
const jpeg = () => new Response(Uint8Array.of(255, 216, 255, 217), { headers: { 'content-type': 'image/jpeg' } });
const invoke = (extra = {}) => run(command, {}, { ...allowed, ...extra });
const onlyOneEdit = result => assert.deepEqual(result.calls.map(call => call.type), ['defer', 'edit']);

afterEach(() => mock.restoreAll());

test('daily poster uses the current guild and resolved embed version and sends one readable reply', async () => {
  const api = mockApi(request => {
    const url = new URL(request.url);
    assert.equal(url.searchParams.get('guildId'), guild.id);
    if (url.pathname === '/api/Quotes/daily') return quote();
    assert.equal(url.pathname, '/api/Quotes/daily/poster');
    assert.equal(request.headers.get(header), version);
    return jpeg();
  });
  const result = await invoke();
  assert.equal(api.mock.callCount(), 2);
  onlyOneEdit(result);
  assert.equal(result.embed.description, text);
  assert.equal(result.embed.fields[0].value, 'Alex, Jo');
  assert.equal(result.embed.image.url, 'attachment://quote-of-the-day.jpg');
  assert.equal(result.reply.files[0].name, 'quote-of-the-day.jpg');
});

test('without Attach Files the bot never requests a poster', async () => {
  const api = mockApi(quote);
  const result = await invoke({ appPermissions: new PermissionsBitField() });
  assert.equal(api.mock.callCount(), 1);
  onlyOneEdit(result);
  assert.equal(result.embed.description, text);
  assert.equal(result.embed.image, undefined);
  assert.equal(result.reply.files, undefined);
});

for (const [scenario, render] of [
  ['cannot fit', () => fail(204)],
  ['renderer unavailable', () => fail(503)],
  ['timed out', () => { throw new DOMException('Timeout', 'TimeoutError'); }],
  ['wrong content type', () => Response.json({})],
  ['corrupt', () => new Response('oops', { headers: { 'content-type': 'image/jpeg' } })],
]) {
  test(`poster ${scenario} still delivers one text reply`, async () => {
    const api = mockApi(request => request.url.includes('/poster?') ? render() : quote());
    const result = await invoke();
    assert.equal(api.mock.callCount(), 2);
    onlyOneEdit(result);
    assert.equal(result.embed.description, text);
    assert.equal(result.embed.image, undefined);
    assert.equal(result.reply.files, undefined);
  });
}

test('a changed or removed pick refreshes text exactly once and skips the stale attachment', async () => {
  const responses = [quote(), fail(409), Response.json({ ...body, quoteText: 'Replacement' }), quote(), fail(404), fail(404)];
  const api = mockApi(() => responses.shift());
  const replacement = await invoke();
  onlyOneEdit(replacement);
  assert.equal(replacement.embed.description, '"Replacement"');
  assert.equal(replacement.embed.image, undefined);
  const empty = await invoke();
  onlyOneEdit(empty);
  assert.match(empty.reply, /No quotes/);
  assert.equal(api.mock.callCount(), 6);
});

test('an upload rejection edits the same reply without stale attachments', async () => {
  mockApi(request => request.url.includes('/poster?') ? jpeg() : quote());
  const sent = [];
  let attempts = 0;
  await invoke({
    async editReply(value) {
      attempts++;
      if (value.files) throw new Error('Missing permissions');
      sent.push(value);
    },
  });
  assert.equal(attempts, 2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].embeds[0].toJSON().description, text);
  assert.equal(sent[0].embeds[0].toJSON().image, undefined);
  assert.deepEqual(sent[0].attachments, []);
});
