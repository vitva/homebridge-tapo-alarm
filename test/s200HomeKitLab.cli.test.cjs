/* eslint-env node */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');

const labScript = path.join(__dirname, '..', 'scripts', 's200-homekit-lab.cjs');

test('S200 HomeKit lab CLI documents both supported button models', () => {
  const result = spawnSync(process.execPath, [labScript, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /S200B\|S200D/);
  assert.match(result.stdout, /virtual HomeKit button accessory/);
});

test('S200 HomeKit lab CLI rejects unsupported models before starting HAP', () => {
  const result = spawnSync(process.execPath, [labScript, 'S200X'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: npm run lab:s200/);
});
