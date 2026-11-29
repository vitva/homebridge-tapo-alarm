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

const NetworkDeviceLocator = require('../src/network/network-device-locator.ts').default;

function createLogger() {
  return {
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    warn: () => undefined
  };
}

test('MAC discovery ignores devices with missing or malformed MAC values', async () => {
  const devices = [
    { ip: '192.0.2.1' },
    { ip: '192.0.2.2', mac: null },
    { ip: '192.0.2.3', mac: '   ' },
    { ip: '192.0.2.4', mac: 'AA:BB:CC:DD:EE:FF' }
  ];
  const locator = new NetworkDeviceLocator(
    createLogger(),
    (mac) => `uuid:${mac}`,
    async () => devices
  );

  const result = await locator.findByMac(' aa:bb:cc:dd:ee:ff ');

  assert.deepEqual(result, {
    ip: '192.0.2.4',
    mac: 'AA:BB:CC:DD:EE:FF',
    uuid: 'uuid:AA:BB:CC:DD:EE:FF'
  });
});

test('IP discovery does not select a matching IP without a valid MAC', async () => {
  const locator = new NetworkDeviceLocator(
    createLogger(),
    (mac) => `uuid:${mac}`,
    async () => [
      { ip: '192.0.2.10' },
      { ip: '192.0.2.10', mac: '' },
      { ip: '192.0.2.10', mac: '11:22:33:44:55:66' }
    ]
  );

  const result = await locator.find({ type: 'IP', value: '192.0.2.10' });

  assert.deepEqual(result, {
    ip: '192.0.2.10',
    mac: '11:22:33:44:55:66',
    uuid: 'uuid:11:22:33:44:55:66'
  });
});

test('MAC discovery safely rejects an empty address', async () => {
  let discoveries = 0;
  const locator = new NetworkDeviceLocator(
    createLogger(),
    (mac) => `uuid:${mac}`,
    async () => {
      discoveries += 1;
      return [];
    }
  );

  assert.equal(await locator.findByMac('   '), null);
  assert.equal(discoveries, 0);
});
