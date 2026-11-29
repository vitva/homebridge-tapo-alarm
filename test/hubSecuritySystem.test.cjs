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

const HubAccessory = require('../src/accessories/Hub/index.ts').default;

function makeCharacteristic() {
  return {
    value: undefined,
    getHandler: undefined,
    setHandler: undefined,
    onGet(handler) {
      this.getHandler = handler;
      return this;
    },
    onSet(handler) {
      this.setHandler = handler;
      return this;
    },
    setProps() {
      return this;
    },
    updateValue(value) {
      this.value = value;
      return this;
    }
  };
}

function makeService() {
  const characteristics = new Map();
  return {
    characteristics,
    setCharacteristic() {
      return this;
    },
    getCharacteristic(type) {
      if (!characteristics.has(type)) {
        characteristics.set(type, makeCharacteristic());
      }
      return characteristics.get(type);
    }
  };
}

function createHub({ sendCommand, getInfo, alarmAcknowledged = false }) {
  const informationService = makeService();
  const securityService = makeService();
  const Service = {
    AccessoryInformation: 'AccessoryInformation',
    SecuritySystem: 'SecuritySystem'
  };
  const Characteristic = {
    Manufacturer: 'Manufacturer',
    Model: 'Model',
    SerialNumber: 'SerialNumber',
    SecuritySystemCurrentState: {
      AWAY_ARM: 1,
      ALARM_TRIGGERED: 4
    },
    SecuritySystemTargetState: {
      DISARM: 3
    }
  };
  const tpLink = { sendCommand, getInfo };
  const accessory = {
    UUID: 'test-h100-uuid',
    context: { tpLink, alarmAcknowledged },
    getService(type) {
      if (type === Service.AccessoryInformation) {
        return informationService;
      }
      return undefined;
    },
    addService(type) {
      assert.equal(type, Service.SecuritySystem);
      return securityService;
    }
  };
  const platform = {
    Service,
    Characteristic,
    api: {
      on: () => undefined,
      updatePlatformAccessories: () => undefined
    }
  };
  const log = {
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    warn: () => undefined
  };
  const hub = new HubAccessory(
    platform,
    accessory,
    log,
    { model: 'H100', mac: 'AA:BB:CC:DD:EE:FF' }
  );

  return {
    hub,
    accessory,
    current: securityService.getCharacteristic(Characteristic.SecuritySystemCurrentState),
    target: securityService.getCharacteristic(Characteristic.SecuritySystemTargetState),
    Characteristic
  };
}

test('HomeKit DISARM stops the H100 siren and acknowledges a still-active alarm', async () => {
  const commands = [];
  let infoReads = 0;
  const { hub, accessory, current, target, Characteristic } = createHub({
    sendCommand: async (command) => {
      commands.push(command);
      return true;
    },
    getInfo: async () => {
      infoReads += 1;
      if (infoReads <= 2) {
        return { in_alarm: true, in_alarm_source: 'camera' };
      }
      return infoReads === 3 ? { in_alarm: false } : { in_alarm: true };
    }
  });

  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);

    await target.setHandler(Characteristic.SecuritySystemTargetState.DISARM);

    assert.deepEqual(commands, ['stopAlarm']);
    assert.equal(infoReads, 2);
    assert.equal(accessory.context.alarmAcknowledged, true);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(target.value, Characteristic.SecuritySystemTargetState.DISARM);

    // A confirmed clear telemetry releases the acknowledgement.
    assert.equal(await current.getHandler(), Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(accessory.context.alarmAcknowledged, false);

    // A subsequent alarm is shown again.
    assert.equal(await current.getHandler(), Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
    assert.equal(infoReads, 4);
  } finally {
    hub.cleanup();
  }
});

test('HomeKit keeps the alarm state on stop failure and permits a retry', async () => {
  const commands = [];
  let infoReads = 0;
  let stopAttempts = 0;
  const { hub, accessory, current, target, Characteristic } = createHub({
    sendCommand: async (command) => {
      commands.push(command);
      stopAttempts += 1;
      return stopAttempts > 1;
    },
    getInfo: async () => {
      infoReads += 1;
      return infoReads === 1
        ? { in_alarm: true, in_alarm_source: 'camera' }
        : { in_alarm: false };
    }
  });

  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);

    await assert.rejects(
      target.setHandler(Characteristic.SecuritySystemTargetState.DISARM),
      /did not confirm/
    );
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
    assert.equal(accessory.context.alarmAcknowledged, false);
    assert.equal(infoReads, 1);

    await target.setHandler(Characteristic.SecuritySystemTargetState.DISARM);

    assert.deepEqual(commands, ['stopAlarm', 'stopAlarm']);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(accessory.context.alarmAcknowledged, false);
  } finally {
    hub.cleanup();
  }
});

test('Persisted stop acknowledgement suppresses stale H100 alarm telemetry after restart', async () => {
  let infoReads = 0;
  const { hub, accessory, current, Characteristic } = createHub({
    alarmAcknowledged: true,
    sendCommand: async () => true,
    getInfo: async () => {
      infoReads += 1;
      return { in_alarm: true, in_alarm_source: 'camera' };
    }
  });

  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(infoReads, 1);
    assert.equal(accessory.context.alarmAcknowledged, true);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(await current.getHandler(), Characteristic.SecuritySystemCurrentState.AWAY_ARM);
  } finally {
    hub.cleanup();
  }
});
