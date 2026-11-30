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

const ButtonAccessory = require('../src/accessories/Button/index.ts').default;

const tick = () => new Promise((resolve) => setImmediate(resolve));

function makeCharacteristic() {
  return {
    value: undefined,
    props: {},
    notifications: [],
    getHandler: undefined,
    onGet(handler) {
      this.getHandler = handler;
      return this;
    },
    setProps(props) {
      this.props = { ...this.props, ...props };
      return this;
    },
    updateValue(value) {
      this.value = value;
      return this;
    },
    sendEventNotification(value) {
      this.notifications.push(value);
      this.value = value;
      return this;
    }
  };
}

function makeService(type, name, subtype) {
  const characteristics = new Map();
  return {
    type,
    name,
    subtype,
    linkedServices: [],
    getCharacteristic(characteristic) {
      if (!characteristics.has(characteristic)) {
        characteristics.set(characteristic, makeCharacteristic());
      }
      return characteristics.get(characteristic);
    },
    addCharacteristic(characteristic) {
      return this.getCharacteristic(characteristic);
    },
    setCharacteristic(characteristic, value) {
      this.getCharacteristic(characteristic).updateValue(value);
      return this;
    },
    addLinkedService(service) {
      this.linkedServices.push(service);
      return this;
    }
  };
}

function createVirtualButton(model, getChildLogs) {
  const Service = {
    AccessoryInformation: 'AccessoryInformation',
    StatelessProgrammableSwitch: 'StatelessProgrammableSwitch',
    ServiceLabel: 'ServiceLabel'
  };
  const Characteristic = {
    Manufacturer: 'Manufacturer',
    Model: 'Model',
    SerialNumber: 'SerialNumber',
    ProgrammableSwitchEvent: {
      SINGLE_PRESS: 0,
      DOUBLE_PRESS: 1
    },
    StatusLowBattery: 'StatusLowBattery',
    ServiceLabelNamespace: {
      ARABIC_NUMERALS: 1
    },
    ServiceLabelIndex: 'ServiceLabelIndex'
  };
  const services = new Map();
  const information = makeService(Service.AccessoryInformation);
  services.set(Service.AccessoryInformation, information);

  const accessory = {
    UUID: `virtual-${model}`,
    context: { tpLink: {} },
    getService(type) {
      return services.get(type);
    },
    addService(type, name, subtype) {
      const key = subtype ? `${type}:${subtype}` : type;
      if (!services.has(key)) {
        services.set(key, makeService(type, name, subtype));
      }
      return services.get(key);
    },
    getServiceById(type, subtype) {
      return services.get(`${type}:${subtype}`);
    },
    services
  };

  const shutdownHandlers = [];
  const platform = {
    Service,
    Characteristic,
    api: {
      on(event, handler) {
        if (event === 'shutdown') shutdownHandlers.push(handler);
      }
    }
  };
  const log = {
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    warn: () => undefined
  };
  const hub = {
    getChildLogs,
    getChildInfo: async () => ({ at_low_battery: false })
  };
  const deviceInfo = {
    device_id: `virtual-${model}-id`,
    model,
    mac: '00:00:00:00:00:01'
  };

  const button = new ButtonAccessory(hub, platform, accessory, log, deviceInfo);
  const clickService = services.get(Service.StatelessProgrammableSwitch);
  const clickCharacteristic = clickService.getCharacteristic(
    Characteristic.ProgrammableSwitchEvent
  );

  return {
    button,
    accessory,
    services,
    shutdownHandlers,
    clickService,
    clickCharacteristic,
    Service,
    Characteristic
  };
}

test('virtual S200B: H100 log events become ordered HomeKit single/double press notifications exactly once', async () => {
  let calls = 0;
  const { button, clickCharacteristic, Characteristic } = createVirtualButton(
    'S200B',
    async () => {
      calls += 1;
      if (calls === 1) {
        return { logs: [{ id: 100, timestamp: 1000, click_type: 'single_click' }] };
      }
      return {
        logs: [
          { id: 102, timestamp: 1002, click_type: 'double_click' },
          { id: 101, timestamp: 1001, click_type: 'single_click' },
          { id: 100, timestamp: 1000, click_type: 'single_click' }
        ]
      };
    }
  );

  try {
    await tick();
    assert.equal(calls, 1, 'startup reads the H100 event log to establish a baseline');
    assert.deepEqual(clickCharacteristic.notifications, [], 'old startup events are not replayed');

    await button.checkStatus(clickCharacteristic);
    assert.deepEqual(
      clickCharacteristic.notifications,
      [
        Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
        Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
      ],
      'new events are delivered to HomeKit in chronological ID order'
    );

    await button.checkStatus(clickCharacteristic);
    assert.equal(clickCharacteristic.notifications.length, 2, 'the same H100 events are not emitted twice');
  } finally {
    button.cleanup();
  }
});

test('virtual S200D: HomeKit exposes labeled click and rotation services and receives both directions', async () => {
  let calls = 0;
  const {
    button,
    accessory,
    services,
    clickCharacteristic,
    Characteristic,
    Service
  } = createVirtualButton('S200D', async () => {
    calls += 1;
    if (calls === 1) {
      return { logs: [{ id: 200, timestamp: 2000, click_type: 'single_click' }] };
    }
    return {
      logs: [
        { id: 204, timestamp: 2004, click_type: 'Rotation', rotation_degrees: -30 },
        { id: 203, timestamp: 2003, click_type: 'Rotation', rotation_degrees: 30 },
        { id: 202, timestamp: 2002, click_type: 'double_click' },
        { id: 201, timestamp: 2001, click_type: 'single_click' }
      ]
    };
  });

  try {
    await tick();
    assert.equal(calls, 1);
    const rightService = services.get(`${Service.StatelessProgrammableSwitch}:s200d-rotation-right`);
    const leftService = services.get(`${Service.StatelessProgrammableSwitch}:s200d-rotation-left`);
    const labelService = services.get(Service.ServiceLabel);
    assert.ok(rightService, 'clockwise rotation has its own HomeKit switch service');
    assert.ok(leftService, 'counter-clockwise rotation has its own HomeKit switch service');
    assert.ok(labelService, 'S200D services share a ServiceLabel service');
    assert.deepEqual(
      [
        clickCharacteristic.value,
        rightService.getCharacteristic(Characteristic.ServiceLabelIndex).value,
        leftService.getCharacteristic(Characteristic.ServiceLabelIndex).value,
        labelService.getCharacteristic(Characteristic.ServiceLabelNamespace).value
      ],
      [undefined, 2, 3, Characteristic.ServiceLabelNamespace.ARABIC_NUMERALS]
    );
    assert.equal(clickServiceLabelIndex(accessory, Service, Characteristic), 1);

    await button.checkStatus(clickCharacteristic);

    assert.deepEqual(
      clickCharacteristic.notifications,
      [
        Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
        Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
      ]
    );
    assert.deepEqual(
      rightService.getCharacteristic(Characteristic.ProgrammableSwitchEvent).notifications,
      [Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS]
    );
    assert.deepEqual(
      leftService.getCharacteristic(Characteristic.ProgrammableSwitchEvent).notifications,
      [Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS]
    );
  } finally {
    button.cleanup();
  }
});

test('virtual S200 button: Homebridge shutdown clears polling and prevents further H100 requests', async () => {
  let calls = 0;
  const {
    button,
    shutdownHandlers,
    clickCharacteristic
  } = createVirtualButton('S200B', async () => {
    calls += 1;
    return { logs: [{ id: 300, timestamp: 3000, click_type: 'single_click' }] };
  });

  await tick();
  assert.equal(calls, 1);
  assert.equal(typeof button.interval, 'object', 'one-second polling starts after the initial baseline');

  shutdownHandlers.forEach((handler) => handler());
  assert.equal(button.interval, undefined, 'shutdown clears the polling interval');
  await button.checkStatus(clickCharacteristic);
  assert.equal(calls, 1, 'stopped accessory does not query H100 again');
  assert.deepEqual(clickCharacteristic.notifications, []);
});

function clickServiceLabelIndex(accessory, Service, Characteristic) {
  return accessory.services
    .get(Service.StatelessProgrammableSwitch)
    .getCharacteristic(Characteristic.ServiceLabelIndex).value;
}
