/* eslint-env node */
const assert = require('node:assert/strict');
const { test } = require('node:test');

require('ts-node').register({
  transpileOnly: true,
  compilerOptions: {
    module: 'CommonJS',
    moduleResolution: 'Node'
  }
});

const { createH100SirenStopHandler } = require('../src/utils/h100Siren.ts');
const TPLink = require('../src/api/TPLink.ts').default;

function createLogger() {
  const entries = [];
  return {
    entries,
    info: (...args) => entries.push(['info', ...args]),
    error: (...args) => entries.push(['error', ...args]),
    debug: () => undefined,
    warn: () => undefined
  };
}

test('H100 stop handler sends one command for concurrent HomeKit writes', async () => {
  const log = createLogger();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const stop = createH100SirenStopHandler(async () => {
    calls += 1;
    await gate;
    return true;
  }, log);

  const first = stop();
  const second = stop();
  assert.strictEqual(first, second);
  release();
  await Promise.all([first, second]);

  assert.equal(calls, 1);
  assert.equal(log.entries.filter(([level]) => level === 'info').length, 1);
});

test('H100 stop handler rejects a negative response and allows a retry', async () => {
  const log = createLogger();
  let calls = 0;
  const stop = createH100SirenStopHandler(async () => {
    calls += 1;
    return calls > 1;
  }, log);

  await assert.rejects(stop(), /did not confirm/);
  await stop();

  assert.equal(calls, 2);
  assert.equal(log.entries.filter(([level]) => level === 'error').length, 1);
  assert.equal(log.entries.filter(([level]) => level === 'info').length, 1);
});

test('H100 stop handler propagates transport errors and allows a retry', async () => {
  const log = createLogger();
  let calls = 0;
  const stop = createH100SirenStopHandler(async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error('network unavailable');
    }
    return true;
  }, log);

  await assert.rejects(stop(), /network unavailable/);
  await stop();

  assert.equal(calls, 2);
});

test('TPLink sends the exact stop_alarm request and never play_alarm', async () => {
  const log = createLogger();
  const link = new TPLink({ ip: '192.0.2.10' }, 'test@example.invalid', 'unused', log);
  const requests = [];
  link.api = {
    needsNewHandshake: () => false,
    sendSecureRequest: async (...args) => {
      requests.push(args);
      return { body: { error_code: 0, result: true } };
    }
  };

  const result = await link.sendCommand('stopAlarm');

  assert.equal(result, true);
  assert.deepEqual(requests, [['stop_alarm', {}, true, false]]);
});

test('TPLink reports a rejected stop_alarm response as failure', async () => {
  const log = createLogger();
  const link = new TPLink({ ip: '192.0.2.10' }, 'test@example.invalid', 'unused', log);
  link.api = {
    needsNewHandshake: () => false,
    sendSecureRequest: async () => ({
      body: { error_code: 0, result: false }
    })
  };

  assert.equal(await link.sendCommand('stopAlarm'), false);
});

test('TPLink converts a stop_alarm transport exception to a failed result', async () => {
  const log = createLogger();
  const link = new TPLink({ ip: '192.0.2.10' }, 'test@example.invalid', 'unused', log);
  link.api = {
    needsNewHandshake: () => false,
    sendSecureRequest: async () => {
      throw new Error('connection lost');
    }
  };

  assert.equal(await link.sendCommand('stopAlarm'), null);
});


test('TPLink serializes commands from different H100 child devices', async () => {
  const log = createLogger();
  const link = new TPLink({ ip: '192.0.2.10' }, 'test@example.invalid', 'unused', log);
  let activeRequests = 0;
  let maxActiveRequests = 0;
  link.api = {
    needsNewHandshake: () => false,
    sendSecureRequest: async () => {
      activeRequests += 1;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, 20));
      activeRequests -= 1;
      return { body: { error_code: 0, result: true } };
    }
  };

  await Promise.all([
    link.sendHubCommand('getTriggerLogs', 'child-1', 'child-1'),
    link.sendHubCommand('getTriggerLogs', 'child-2', 'child-2')
  ]);

  assert.equal(maxActiveRequests, 1);
});
