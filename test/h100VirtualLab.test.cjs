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
    getCharacteristic(type) {
      if (!characteristics.has(type)) {
        characteristics.set(type, makeCharacteristic());
      }
      return characteristics.get(type);
    },
    setCharacteristic() {
      return this;
    }
  };
}

function createHub({ getInfo, sendCommand = async () => true, alarmAcknowledged = false }) {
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
  const accessory = {
    UUID: 'virtual-h100',
    context: { tpLink: { getInfo, sendCommand }, alarmAcknowledged },
    getService(type) {
      return type === Service.AccessoryInformation ? informationService : undefined;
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
    { model: 'H100 Virtual', mac: '00:00:00:00:00:01' }
  );

  return {
    hub,
    accessory,
    current: securityService.getCharacteristic(Characteristic.SecuritySystemCurrentState),
    target: securityService.getCharacteristic(Characteristic.SecuritySystemTargetState),
    Characteristic
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('virtual H100: overlapping alarm polls share one in-flight request', async () => {
  let reads = 0;
  let release;
  const response = new Promise((resolve) => {
    release = resolve;
  });
  const { hub, current, Characteristic } = createHub({
    getInfo: async () => {
      reads += 1;
      return response;
    }
  });

  try {
    const callers = Array.from({ length: 100 }, () => hub.pollAlarmState());
    assert.ok(callers.every((promise) => promise === callers[0]));
    assert.equal(reads, 1);

    release({ in_alarm: true, in_alarm_source: 'virtual-camera' });
    await Promise.all(callers);

    assert.equal(reads, 1);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
  } finally {
    hub.cleanup();
  }
});


test('virtual H100: 200 consecutive alarm edges preserve every state transition', async () => {
  let reads = 0;
  const { hub, current, Characteristic } = createHub({
    getInfo: async () => ({ in_alarm: reads++ % 2 === 0 })
  });

  try {
    await hub.pollAlarmState();
    for (let edge = 0; edge < 200; edge += 1) {
      if (edge > 0) {
        await hub.pollAlarmState();
      }
      const expected = edge % 2 === 0
        ? Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
        : Characteristic.SecuritySystemCurrentState.AWAY_ARM;
      assert.equal(current.value, expected);
    }
    assert.equal(reads, 200);
  } finally {
    hub.cleanup();
  }
});


test('virtual H100: 10000 polls recover through repeated transport failures', async () => {
  let reads = 0;
  const { hub, current, Characteristic } = createHub({
    getInfo: async () => {
      reads += 1;
      if (reads % 101 === 0) {
        throw new Error('simulated intermittent transport failure');
      }
      return { in_alarm: reads % 2 === 0 };
    }
  });

  try {
    await hub.pollAlarmState();
    let expectedAlarm = false;
    assert.equal(reads, 1);

    for (let poll = 0; poll < 10000; poll += 1) {
      const nextRead = reads + 1;
      await hub.pollAlarmState();

      if (nextRead % 101 !== 0) {
        expectedAlarm = nextRead % 2 === 0;
      }

      assert.equal(
        hub.lastAlarmState,
        expectedAlarm,
        `last known alarm state after poll ${poll + 1}`
      );
      assert.equal(
        current.value,
        expectedAlarm
          ? Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
          : Characteristic.SecuritySystemCurrentState.AWAY_ARM
      );
    }

    assert.equal(reads, 10001);
  } finally {
    hub.cleanup();
  }
});

test('virtual H100: cleanup stops the one-second polling timer', async () => {
  let reads = 0;
  const { hub } = createHub({
    getInfo: async () => {
      reads += 1;
      return { in_alarm: false };
    }
  });

  await hub.pollAlarmState();
  const readsAtCleanup = reads;
  hub.cleanup();

  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(reads, readsAtCleanup);
});

test('virtual H100: polling recovers after offline and malformed responses', async () => {
  let reads = 0;
  const { hub, current, Characteristic } = createHub({
    getInfo: async () => {
      reads += 1;
      if (reads === 1) {
        throw new Error('simulated H100 offline');
      }
      if (reads === 2) {
        return null;
      }
      if (reads === 3) {
        return { in_alarm: 'true' };
      }
      return { in_alarm: true, in_alarm_source: 'virtual-camera' };
    }
  });

  try {
    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);

    await hub.pollAlarmState();
    await hub.pollAlarmState();
    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);
    assert.equal(reads, 4);
  } finally {
    hub.cleanup();
  }
});

test('virtual H100: missing alarm flag does not clear a known alarm or its acknowledgement', async () => {
  let reads = 0;
  const { hub, accessory, current, Characteristic } = createHub({
    getInfo: async () => {
      reads += 1;
      if (reads === 1) return { in_alarm: true };
      if (reads === 2) return { device_on: true };
      return { in_alarm: false };
    }
  });

  try {
    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);

    hub.setAlarmAcknowledged(true);
    hub.updateHomeKitSecurityState(false);
    await hub.pollAlarmState();
    assert.equal(hub.lastAlarmState, true);
    assert.equal(accessory.context.alarmAcknowledged, true);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);

    await hub.pollAlarmState();
    assert.equal(hub.lastAlarmState, false);
    assert.equal(accessory.context.alarmAcknowledged, false);
  } finally {
    hub.cleanup();
  }
});

test('virtual H100: rapid clear and retrigger transitions are reflected in order', async () => {
  const states = [true, false, true, false];
  let reads = 0;
  const { hub, current, Characteristic } = createHub({
    getInfo: async () => ({ in_alarm: states[reads++] })
  });

  try {
    await tick();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);

    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);

    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED);

    await hub.pollAlarmState();
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(reads, 4);
  } finally {
    hub.cleanup();
  }
});

test('virtual H100: HomeKit stop waits for an existing poll and suppresses stale alarm telemetry', async () => {
  let release;
  let reads = 0;
  let stops = 0;
  const response = new Promise((resolve) => {
    release = resolve;
  });
  const { hub, current, target, Characteristic } = createHub({
    getInfo: async () => {
      reads += 1;
      return response;
    },
    sendCommand: async (command) => {
      assert.equal(command, 'stopAlarm');
      stops += 1;
      return true;
    }
  });

  try {
    const stopping = target.setHandler(Characteristic.SecuritySystemTargetState.DISARM);
    await tick();
    assert.equal(stops, 1);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);

    let completed = false;
    void stopping.then(() => { completed = true; });
    await tick();
    assert.equal(completed, false);

    release({ in_alarm: true, in_alarm_source: 'stale-camera-event' });
    await stopping;

    assert.equal(reads, 1);
    assert.equal(current.value, Characteristic.SecuritySystemCurrentState.AWAY_ARM);
    assert.equal(target.value, Characteristic.SecuritySystemTargetState.DISARM);
  } finally {
    hub.cleanup();
  }
});

test('virtual H100: simultaneous HomeKit stop writes send one stop_alarm command', async () => {
  let release;
  let stops = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const { hub, target, Characteristic } = createHub({
    getInfo: async () => ({ in_alarm: true }),
    sendCommand: async () => {
      stops += 1;
      await gate;
      return true;
    }
  });

  try {
    await tick();
    const first = target.setHandler(Characteristic.SecuritySystemTargetState.DISARM);
    const second = target.setHandler(Characteristic.SecuritySystemTargetState.DISARM);
    await tick();
    assert.equal(stops, 1);

    release();
    await Promise.all([first, second]);
    assert.equal(stops, 1);
    assert.equal(hub.alarmAcknowledged, true);
  } finally {
    hub.cleanup();
  }
});
