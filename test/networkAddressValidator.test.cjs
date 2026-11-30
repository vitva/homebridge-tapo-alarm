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

const { NetworkAddressValidator } = require('../src/network/network-address-validator.ts');

test('accepts valid IPv4 and MAC addresses', () => {
  assert.equal(NetworkAddressValidator.validate({ type: 'IP', value: '192.168.1.10' }), true);
  assert.equal(NetworkAddressValidator.validate({ type: 'MAC', value: 'AA:BB:CC:DD:EE:FF' }), true);
});

test('rejects placeholder and malformed addresses', () => {
  assert.equal(NetworkAddressValidator.validate({ type: 'MAC', value: 'test-value' }), false);
  assert.equal(NetworkAddressValidator.validate({ type: 'IP', value: '999.999.999.999' }), false);
  assert.equal(NetworkAddressValidator.validate({ type: 'MAC', value: '   ' }), false);
  assert.equal(NetworkAddressValidator.validate(null), false);
  assert.equal(NetworkAddressValidator.validate({ type: 'OTHER', value: 'test-value' }), false);
});
