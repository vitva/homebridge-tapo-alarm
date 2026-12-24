/* eslint-env node */
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');

require('ts-node').register({
  transpileOnly: true,
  compilerOptions: {
    module: 'CommonJS',
    moduleResolution: 'Node'
  }
});

let hap;
try {
  hap = require('@homebridge/hap-nodejs');
} catch {
  hap = require('hap-nodejs');
}

const { Accessory, Characteristic, Service, uuid } = hap;
const ButtonAccessory = require('../src/accessories/Button/index.ts').default;

const TapoAccessory = require('../src/@types/TapoAccessory.ts').default;

test('H100 child discovery recognizes button category even when device type is SMART.BUTTON', () => {
  const child = {
    device_id: 'virtual-button',
    type: 'SMART.BUTTON',
    category: 'button',
    model: 'S200B'
  };

  assert.equal(TapoAccessory.GetChildType(child), 'LightBulb');
});

test('H100 child discovery still recognizes sensor-type buttons', () => {
  const child = {
    device_id: 'virtual-sensor-button',
    type: 'SENSOR',
    category: 'button',
    model: 'S200D'
  };

  assert.equal(TapoAccessory.GetChildType(child), 'LightBulb');
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

function createButton(model, logResponses) {
  const username = model === 'S200D'
    ? '02:00:00:00:20:02'
    : '02:00:00:00:20:01';
  const accessory = new Accessory(
    `Virtual Tapo ${model}`,
    uuid.generate(`virtual-tapo-${model}-button-integration`)
  );
  let requests = 0;
  const hub = {
    getChildLogs: async (deviceId) => {
      assert.equal(deviceId, `virtual-${model.toLowerCase()}`);
      const response = logResponses[Math.min(requests, logResponses.length - 1)];
      requests += 1;
      return response;
    },
    getChildInfo: async () => ({ at_low_battery: false })
  };
  accessory.context = { tpLink: {} };

  const api = new EventEmitter();
  const platform = { Service, Characteristic, api };
  const log = {
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    warn: () => undefined
  };
  const deviceInfo = {
    device_id: `virtual-${model.toLowerCase()}`,
    model,
    mac: username,
    type: 'SENSOR',
    category: 'button'
  };

  const button = new ButtonAccessory(
    hub,
    platform,
    accessory,
    log,
    deviceInfo
  );

  return { accessory, button, requests: () => requests, username };
}

async function waitForInitialCursor(requests) {
  for (let attempt = 0; attempt < 20 && requests() === 0; attempt += 1) {
    await tick();
  }
  assert.equal(requests(), 1, 'button reads the H100 event baseline during setup');
  await tick();
}

function spyOnEvent(characteristic) {
  const events = [];
  characteristic.sendEventNotification = (value) => {
    events.push(value);
  };
  return events;
}

test('virtual S200B: H100 single/double clicks reach the HomeKit switch characteristic once', async () => {
  const { accessory, button, requests, username } = createButton('S200B', [
    { logs: [{ id: 10, timestamp: 1000, click_type: 'single_click' }] },
    {
      logs: [
        { id: 12, timestamp: 1002, click_type: 'double_click' },
        { id: 11, timestamp: 1001, click_type: 'single_click' }
      ]
    },
    {
      logs: [
        { id: 12, timestamp: 1002, click_type: 'double_click' },
        { id: 11, timestamp: 1001, click_type: 'single_click' }
      ]
    }
  ]);

  try {
    await waitForInitialCursor(requests);
    const service = accessory.getService(Service.StatelessProgrammableSwitch);
    assert.ok(service, 'S200B exposes a StatelessProgrammableSwitch service');

    const eventCharacteristic = service.getCharacteristic(
      Characteristic.ProgrammableSwitchEvent
    );
    const events = spyOnEvent(eventCharacteristic);

    await button.checkStatus(eventCharacteristic);
    await button.checkStatus(eventCharacteristic);

    assert.deepEqual(events, [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
    ]);
    assert.deepEqual(
      eventCharacteristic.props.validValues,
      [
        Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
        Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
      ]
    );
  } finally {
    button.cleanup();
    Accessory.cleanupAccessoryData(username);
  }
});

test('virtual S200D: clicks and both rotation directions reach their separate HomeKit services', async () => {
  const { accessory, button, requests, username } = createButton('S200D', [
    { logs: [{ id: 20, timestamp: 2000, click_type: 'single_click' }] },
    {
      logs: [
        { id: 24, timestamp: 2004, click_type: 'Rotation', rotation_degrees: -30 },
        { id: 23, timestamp: 2003, click_type: 'double_click' },
        { id: 22, timestamp: 2002, click_type: 'Rotation', rotation_degrees: 45 },
        { id: 21, timestamp: 2001, click_type: 'single_click' }
      ]
    }
  ]);

  try {
    await waitForInitialCursor(requests);
    const clickService = accessory.getService(Service.StatelessProgrammableSwitch);
    const clickCharacteristic = clickService.getCharacteristic(
      Characteristic.ProgrammableSwitchEvent
    );
    const clickEvents = spyOnEvent(clickCharacteristic);

    const clockwiseService = accessory.getServiceById(
      Service.StatelessProgrammableSwitch,
      's200d-rotation-right'
    );
    const counterClockwiseService = accessory.getServiceById(
      Service.StatelessProgrammableSwitch,
      's200d-rotation-left'
    );
    assert.ok(clockwiseService, 'S200D exposes a clockwise rotation service');
    assert.ok(counterClockwiseService, 'S200D exposes a counter-clockwise rotation service');

    const clockwiseCharacteristic = clockwiseService.getCharacteristic(
      Characteristic.ProgrammableSwitchEvent
    );
    const counterClockwiseCharacteristic = counterClockwiseService.getCharacteristic(
      Characteristic.ProgrammableSwitchEvent
    );
    const clockwiseEvents = spyOnEvent(clockwiseCharacteristic);
    const counterClockwiseEvents = spyOnEvent(counterClockwiseCharacteristic);

    const labelService = accessory.getService(Service.ServiceLabel);
    assert.ok(labelService, 'S200D exposes the shared ServiceLabel service');
    assert.equal(
      clickService.getCharacteristic(Characteristic.ServiceLabelIndex).value,
      1
    );
    assert.equal(
      clockwiseService.getCharacteristic(Characteristic.ServiceLabelIndex).value,
      2
    );
    assert.equal(
      counterClockwiseService.getCharacteristic(Characteristic.ServiceLabelIndex).value,
      3
    );
    assert.ok(clickService.linkedServices.includes(labelService));
    assert.ok(clockwiseService.linkedServices.includes(labelService));
    assert.ok(counterClockwiseService.linkedServices.includes(labelService));

    await button.checkStatus(clickCharacteristic);

    assert.deepEqual(clickEvents, [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
    ]);
    assert.deepEqual(clockwiseEvents, [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS
    ]);
    assert.deepEqual(counterClockwiseEvents, [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS
    ]);
    assert.deepEqual(
      clockwiseCharacteristic.props.validValues,
      [Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS]
    );
    assert.deepEqual(
      counterClockwiseCharacteristic.props.validValues,
      [Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS]
    );
  } finally {
    button.cleanup();
    Accessory.cleanupAccessoryData(username);
  }
});

test('virtual S200 buttons: shutdown during initial H100 request does not start polling', async () => {
  let releaseInitial;
  const initialResponse = new Promise((resolve) => {
    releaseInitial = resolve;
  });
  const { accessory, button, username } = createButton('S200B', [
    initialResponse,
    { logs: [{ id: 2, timestamp: 2, click_type: 'single_click' }] }
  ]);

  try {
    button.cleanup();
    releaseInitial({ logs: [{ id: 1, timestamp: 1, click_type: 'single_click' }] });
    await tick();
    assert.equal(button.interval, undefined);
  } finally {
    button.cleanup();
    Accessory.cleanupAccessoryData(username);
  }
});
