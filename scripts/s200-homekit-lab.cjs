/* eslint-env node */
/* eslint-disable no-console */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const readline = require('node:readline');

if (process.argv[2] === '--help' || process.argv[2] === '-h') {
  console.log('Usage: npm run lab:s200 -- [S200B|S200D]');
  console.log('Starts a pairable virtual HomeKit button accessory backed by a mock H100 event log.');
  process.exit(0);
}

const model = (process.argv[2] || 'S200B').toUpperCase();
if (!['S200B', 'S200D'].includes(model)) {
  console.error('Usage: npm run lab:s200 -- [S200B|S200D]');
  process.exit(1);
}

// Keep pairing data separate from the real Homebridge installation.
const storagePath = process.env.HAP_LAB_STORAGE_PATH
  || path.join(os.homedir(), '.homebridge-s200-button-lab');
fs.mkdirSync(storagePath, { recursive: true });

require('ts-node').register({
  transpileOnly: true,
  compilerOptions: { module: 'CommonJS', moduleResolution: 'Node' }
});

let hap;
try {
  hap = require('@homebridge/hap-nodejs');
} catch {
  hap = require('hap-nodejs');
}

const { Accessory, Categories, Characteristic, HAPStorage, Service, uuid } = hap;
if (!HAPStorage || typeof HAPStorage.setCustomStoragePath !== 'function') {
  throw new Error('This HAP-NodeJS version does not support isolated lab storage.');
}
HAPStorage.setCustomStoragePath(storagePath);
const ButtonAccessory = require('../src/accessories/Button/index.ts').default;

const username = model === 'S200D' ? '02:00:00:20:00:02' : '02:00:00:20:00:01';
const pincode = process.env.HAP_PINCODE || '031-45-154';
const deviceId = `virtual-${model.toLowerCase()}-lab`;
const logs = [{ id: 100, timestamp: Date.now(), click_type: 'single_click' }];
let nextEventId = 100;
let closing = false;

const accessory = new Accessory(
  `Tapo ${model} — HomeKit Lab`,
  uuid.generate(`tapo-${model.toLowerCase()}-homekit-lab`)
);
accessory.context = { tpLink: {} };

const api = new EventEmitter();
const platform = { Service, Characteristic, api };
const logger = {
  info: (...args) => console.log('[plugin]', ...args),
  warn: (...args) => console.warn('[plugin]', ...args),
  error: (...args) => console.error('[plugin]', ...args),
  debug: (...args) => console.log('[debug]', ...args)
};

const hub = {
  getChildLogs: async (requestedId) => {
    if (requestedId !== deviceId) {
      throw new Error(`Unexpected virtual device ID: ${requestedId}`);
    }
    return { logs: [...logs].sort((a, b) => b.id - a.id).slice(0, 20) };
  },
  getChildInfo: async () => ({ at_low_battery: false })
};

const deviceInfo = {
  device_id: deviceId,
  model,
  mac: username,
  type: 'SENSOR',
  category: 'button'
};

const button = new ButtonAccessory(hub, platform, accessory, logger, deviceInfo);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPolling() {
  for (let attempt = 0; attempt < 100 && !button.interval; attempt += 1) {
    await sleep(50);
  }
  if (!button.interval) {
    throw new Error('S200 accessory did not finish its initial H100 event-log read.');
  }
}

function addEvent(event) {
  const entry = {
    id: ++nextEventId,
    timestamp: Date.now(),
    ...event
  };
  logs.unshift(entry);
  console.log(`Queued virtual H100 event #${entry.id}:`, event.click_type,
    event.rotation_degrees === undefined ? '' : `${event.rotation_degrees}°`);
  console.log('The plugin will poll the event log and notify the paired HomeKit controller.');
}

function printMenu() {
  console.log('');
  console.log(`Virtual ${model} is ready. Enter a command and press Return:`);
  console.log('  1  Single press');
  console.log('  2  Double press');
  if (model === 'S200D') {
    console.log('  3  Rotate clockwise (+45°)');
    console.log('  4  Rotate counter-clockwise (-45°)');
  }
  console.log('  q  Stop the lab');
  console.log('');
}

function shutdown() {
  if (closing) {
    return;
  }
  closing = true;
  console.log('Stopping virtual S200 lab…');
  button.cleanup();
  api.emit('shutdown');
  void accessory.unpublish().catch((error) => {
    console.error('Error while unpublishing the virtual accessory:', error);
  });
  process.exitCode = 0;
}

async function main() {
  await waitForPolling();

  await accessory.publish({
    username,
    pincode,
    category: Categories.PROGRAMMABLE_SWITCH
  });

  console.log('');
  console.log('======================================================');
  console.log(`  HomeKit laboratory: Tapo ${model}`);
  console.log('======================================================');
  console.log('Accessory:', accessory.displayName);
  console.log('Pairing code:', pincode);
  console.log('HAP username:', username);
  console.log('Pair it in Apple Home → Add Accessory → More Options.');
  console.log('Pairing storage:', storagePath);
  console.log('The lab uses a separate HAP storage directory and does not change Homebridge config.');
  printMenu();

  const input = readline.createInterface({ input: process.stdin, output: process.stdout });
  input.on('line', (line) => {
    const command = line.trim().toLowerCase();
    if (command === 'q' || command === 'quit' || command === 'exit') {
      input.close();
      shutdown();
      return;
    }
    if (command === '1') {
      addEvent({ click_type: 'single_click' });
    } else if (command === '2') {
      addEvent({ click_type: 'double_click' });
    } else if (model === 'S200D' && command === '3') {
      addEvent({ click_type: 'Rotation', rotation_degrees: 45 });
    } else if (model === 'S200D' && command === '4') {
      addEvent({ click_type: 'Rotation', rotation_degrees: -45 });
    } else {
      console.log('Unknown command. Enter one of the listed numbers or q.');
    }
  });
  input.on('close', shutdown);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((error) => {
  console.error('Unable to start S200 HomeKit lab:', error);
  shutdown();
});
