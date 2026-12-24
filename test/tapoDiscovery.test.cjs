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

const {
  isTapoH100,
  parseTapoDiscoveryMessage
} = require('../src/network/tapo-discovery.ts');

test('parses a Tapo UDP discovery response', () => {
  const payload = {
    result: {
      device_id: 'device-id',
      ip: '192.0.2.20',
      mac: 'aa:bb:cc:dd:ee:ff',
      device_type: 'SMART.TAPOHUB',
      device_model: 'H100(US)',
      nickname: 'Alarm hub',
      mgt_encrypt_schm: {
        encrypt_type: 'KLAP',
        http_port: 80
      }
    }
  };
  const message = Buffer.concat([
    Buffer.alloc(16),
    Buffer.from(JSON.stringify(payload))
  ]);

  const device = parseTapoDiscoveryMessage(message, '192.0.2.20');

  assert.deepEqual(device, {
    id: 'device-id',
    ip: '192.0.2.20',
    mac: 'AA:BB:CC:DD:EE:FF',
    type: 'SMART.TAPOHUB',
    model: 'H100',
    protocol: 'klap',
    port: 80,
    nickname: 'Alarm hub'
  });
  assert.equal(isTapoH100(device), true);
});

test('recognizes H100 hubs by model or hub device type', () => {
  assert.equal(isTapoH100({
    id: 'one', ip: '192.0.2.1', mac: '', type: 'SMART.TAPOHUB',
    model: '', protocol: 'klap', port: 80, nickname: ''
  }), true);

  assert.equal(isTapoH100({
    id: 'two', ip: '192.0.2.2', mac: '', type: 'SMART.TAPOPLUG',
    model: 'H100', protocol: 'klap', port: 80, nickname: ''
  }), true);

  assert.equal(isTapoH100({
    id: 'three', ip: '192.0.2.3', mac: '', type: 'SMART.HUB',
    model: '', protocol: 'klap', port: 80, nickname: ''
  }), true);

  assert.equal(isTapoH100({
    id: 'four', ip: '192.0.2.4', mac: '', type: 'SMART.TAPOPLUG',
    model: 'P110', protocol: 'klap', port: 80, nickname: ''
  }), false);
});

test('ignores malformed and unrelated UDP payloads', () => {
  assert.equal(parseTapoDiscoveryMessage(Buffer.from('not-json'), '192.0.2.5'), null);
  assert.equal(
    parseTapoDiscoveryMessage(
      Buffer.concat([Buffer.alloc(16), Buffer.from(JSON.stringify({ result: {} }))]),
      '192.0.2.5'
    ),
    null
  );
});
