import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { KEY } from '../src/settings.js';

async function host(t, settings = {}, more = []) {
  const chat = [{ name: 'System', is_system: true, extra: { type: 'generic' }, mes: 'System text.' },
    { name: 'User', is_user: true, mes: 'User text.' }, { name: 'Character', mes: 'Visible reply.' }, ...more];
  const { window } = new JSDOM(`<!doctype html><div id="extensions_settings2"></div><div id="extensionsMenu"></div>
    <div id="message_template"><div class="mes_buttons"></div></div><div id="chat">
    ${chat.map((message, id) => `<div class="mes" mesid="${id}"><div class="mes_buttons"></div><div class="mes_text">${message.mes}</div></div>`).join('')}</div>`);
  const { document } = window;
  const events = new Map();
  const context = {
    chat, name2: 'Character',
    event_types: { CHARACTER_MESSAGE_RENDERED: 'rendered' },
    eventSource: { on: (event, handler) => events.set(event, handler) },
    extensionSettings: { [KEY]: {
      follow: false,
      sources: { openai: { url: 'https://voice.example/v1', key: 'dummy-test-key' } },
      voices: { narrator: { source: 'openai', model: 'test-tts' }, character: { source: 'openai', model: 'test-tts' } },
      ...settings,
    } },
    saveSettingsDebounced() {},
  };
  const calls = [];
  window.fetch = async (url, init) => {
    if (init.method === 'GET') return Response.json({ data: [] });
    calls.push(JSON.parse(init.body).input);
    return new Promise(() => {});
  };
  window.Audio = class { play() {} pause() {} };
  window.URL.createObjectURL = () => 'blob:test';
  const globals = { window, document, Element: window.Element, SillyTavern: { getContext: () => context } };
  Object.assign(globalThis, globals);
  t.after(() => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.close();
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  await import(`../index.js?${encodeURIComponent(t.name)}`);
  if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  return { window, document, calls, rendered: events.get('rendered') };
}

test('chat: a system message has no read button and cannot be played manually', async t => {
  const { document, calls } = await host(t);
  const system = document.querySelector('[mesid="0"]');
  const replyButton = document.querySelector('[mesid="2"] .sv-mes-btn');
  replyButton.click();
  const body = system.querySelector('.mes_text');
  document.caretPositionFromPoint = () => ({ offsetNode: body.firstChild, offset: 0 });
  body.click();
  assert.deepEqual(calls, ['Visible reply.']);
  assert.equal(system.querySelector('.sv-mes-btn'), null);
  assert.equal(document.querySelector('#message_template .sv-mes-btn'), null);
  const staleButton = replyButton.cloneNode();
  system.querySelector('.mes_buttons').append(staleButton);
  staleButton.click();
  assert.deepEqual(calls, ['Visible reply.']);
  assert.ok(document.querySelector('[mesid="1"] .sv-mes-btn'));
});

test('chat: scheduled autoplay checks the player flags again on every attempt', async t => {
  const { window, document, calls, rendered } = await host(t, { autoplay: true });
  const queue = [];
  t.mock.method(window, 'setTimeout', callback => queue.push(callback));
  const attempt = () => queue.shift()();
  const enabled = document.querySelector('[data-path="enabled"]');
  const autoplay = document.querySelector('[data-path="autoplay"]');
  const wand = document.querySelector('#sv_wand');
  rendered(2);
  enabled.click();
  attempt();
  assert.deepEqual(calls, []);
  enabled.click();

  rendered(2);
  wand.click();
  attempt();
  assert.deepEqual(calls, []);
  wand.click();

  document.body.dataset.generating = '1';
  rendered(2);
  attempt();
  assert.deepEqual(calls, []);
  delete document.body.dataset.generating;
  autoplay.click();
  attempt();
  assert.deepEqual(calls, []);
  autoplay.click();

  rendered(2);
  attempt();
  assert.deepEqual(calls, ['Visible reply.']);
});

test('chat: preview and save report HTTP failures without the provider body', async t => {
  const logs = t.mock.method(console, 'log', () => {});
  const { document, window } = await host(t, { debug: true, download: true });
  let status = 500;
  window.fetch = async (url, init) => Response.json({ error: { message: `Echo: ${init.headers.Authorization}` } }, { status });
  const settled = () => new Promise(resolve => setImmediate(resolve));

  document.querySelector('[data-test="narrator"]').click();
  await settled();
  assert.equal(document.querySelector('[data-status="voices"]').textContent, 'HTTP 500');
  assert.deepEqual(logs.mock.calls.find(call => call.arguments[1] === 'the voice sample failed')?.arguments.slice(1),
    ['the voice sample failed', 'HTTP 500']);

  status = 400;
  document.querySelector('[data-act="save"]').click();
  await settled();
  assert.equal(document.querySelector('.sv-sub').textContent, 'HTTP 400');
  assert.deepEqual(logs.mock.calls.find(call => call.arguments[1] === 'saving failed')?.arguments.slice(1),
    ['saving failed', 'HTTP 400']);
});

test('chat: a reply hidden from the prompt keeps its read button and plays by hand', async t => {
  const { document, calls } = await host(t, {}, [{ name: 'Character', is_system: true, mes: 'Hidden reply.' }]);
  const button = document.querySelector('[mesid="3"] .sv-mes-btn');
  assert.ok(button);
  button.click();
  assert.deepEqual(calls, ['Hidden reply.']);
});
