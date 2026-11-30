/* eslint-env node */
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');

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

const configureHapStorage = require('./hap-storage.cjs');
const cleanupHapStorage = configureHapStorage(hap);
test.after(() => cleanupHapStorage());

const { Accessory, Categories, Characteristic, Service, uuid } = hap;
const ButtonAccessory = require('../src/accessories/Button/index.ts').default;

function request(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try {
          resolve({ status: res.statusCode, data: text ? JSON.parse(text) : undefined });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function startButtonLab(model) {
  const username = model === 'S200D' ? '02:00:00:00:20:02' : '02:00:00:00:20:01';
  const deviceId = `virtual-${model.toLowerCase()}-hap-lab`;
  const accessory = new Accessory(
    `Virtual Tapo ${model}`,
    uuid.generate(`virtual-tapo-${model.toLowerCase()}-hap-lab`)
  );
  const logs = [{ id: 100, timestamp: 1000, click_type: 'single_click' }];
  let nextId = 100;
  let listeningResolve;
  let listeningReject;
  const listening = new Promise((resolve, reject) => {
    listeningResolve = resolve;
    listeningReject = reject;
  });
  const listeningTimeout = setTimeout(
    () => listeningReject(new Error('HAP server did not start listening')),
    10000
  );
  accessory.once('listening', (port) => listeningResolve(port));
  accessory.context = { tpLink: {} };

  const hub = {
    getChildLogs: async (requestedId) => {
      assert.equal(requestedId, deviceId);
      return { logs: [...logs].sort((a, b) => b.id - a.id).slice(0, 20) };
    },
    getChildInfo: async () => ({ at_low_battery: false })
  };
  const api = new EventEmitter();
  const platform = { Service, Characteristic, api };
  const log = {
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    warn: () => undefined
  };
  const button = new ButtonAccessory(hub, platform, accessory, log, {
    device_id: deviceId,
    model,
    mac: username,
    type: 'SENSOR',
    category: 'button'
  });

  try {
    for (let attempt = 0; attempt < 100 && !button.interval; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(button.interval, 'S200 establishes its initial H100 event-log cursor');

    await accessory.publish({
      username,
      pincode: '031-45-154',
      category: Categories.PROGRAMMABLE_SWITCH,
      port: 0,
      bind: '127.0.0.1',
      addIdentifyingMaterial: false
    }, true);
    const port = await listening;
    clearTimeout(listeningTimeout);
    accessory._server.allowInsecureRequest = true;

    const addEvent = (event) => {
      logs.unshift({ id: ++nextId, timestamp: 1000 + nextId, ...event });
    };

    return {
      accessory,
      button,
      port,
      username,
      addEvent,
      async close() {
        clearTimeout(listeningTimeout);
        button.cleanup();
        api.emit('shutdown');
        await accessory.unpublish();
        Accessory.cleanupAccessoryData(username);
      }
    };
  } catch (error) {
    clearTimeout(listeningTimeout);
    button.cleanup();
    api.emit('shutdown');
    await accessory.unpublish();
    Accessory.cleanupAccessoryData(username);
    throw error;
  }
}

function getServiceData(accessories, serviceType) {
  const primary = accessories.find((item) => item.aid === 1);
  assert.ok(primary, 'HAP database contains the virtual S200 accessory');
  return primary.services.filter((service) => service.type === serviceType);
}

function getCharacteristicData(service, characteristicType) {
  return service.characteristics.find((item) => item.type === characteristicType);
}

test('real HAP server exposes S200B and delivers single/double press events from the virtual H100 log', async () => {
  const lab = await startButtonLab('S200B');
  try {
    const database = await request(lab.port, '/accessories');
    assert.equal(database.status, 200);

    const switchType = uuid.toShortForm(Service.StatelessProgrammableSwitch.UUID);
    const eventType = uuid.toShortForm(Characteristic.ProgrammableSwitchEvent.UUID);
    const services = getServiceData(database.data.accessories, switchType);
    assert.equal(services.length, 1, 'S200B exposes exactly one programmable switch service');

    const eventData = getCharacteristicData(services[0], eventType);
    assert.ok(eventData, 'ProgrammableSwitchEvent is exposed over HAP');
    assert.ok(eventData.perms.includes('ev'), 'ProgrammableSwitchEvent supports event notifications');
    assert.deepEqual(eventData['valid-values'], [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
    ]);

    const service = lab.accessory.getService(Service.StatelessProgrammableSwitch);
    const eventCharacteristic = service.getCharacteristic(Characteristic.ProgrammableSwitchEvent);
    const emitted = [];
    eventCharacteristic.on('change', (change) => emitted.push(change.newValue));

    lab.addEvent({ click_type: 'single_click' });
    lab.addEvent({ click_type: 'double_click' });
    await lab.button.checkStatus(eventCharacteristic);
    await lab.button.checkStatus(eventCharacteristic);

    assert.deepEqual(emitted, [
      Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
    ], 'the real HAP characteristic emits both button events in order');
    assert.equal(
      eventCharacteristic.value,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS
    );

    assert.equal(
      eventCharacteristic.value,
      Characteristic.ProgrammableSwitchEvent.DOUBLE_PRESS,
      'the HAP characteristic retains the last emitted event'
    );
  } finally {
    await lab.close();
  }
});

test('real HAP server exposes S200D click and two labelled rotation services with event delivery', async () => {
  const lab = await startButtonLab('S200D');
  try {
    const database = await request(lab.port, '/accessories');
    assert.equal(database.status, 200);

    const switchType = uuid.toShortForm(Service.StatelessProgrammableSwitch.UUID);
    const eventType = uuid.toShortForm(Characteristic.ProgrammableSwitchEvent.UUID);
    const labelIndexType = uuid.toShortForm(Characteristic.ServiceLabelIndex.UUID);
    const services = getServiceData(database.data.accessories, switchType);
    assert.equal(services.length, 3, 'S200D exposes click, clockwise, and counter-clockwise services');

    const indexes = services
      .map((service) => getCharacteristicData(service, labelIndexType)?.value)
      .sort((a, b) => a - b);
    assert.deepEqual(indexes, [1, 2, 3]);

    for (const service of services) {
      const eventData = getCharacteristicData(service, eventType);
      assert.ok(eventData, 'each programmable switch service exposes its event characteristic');
      assert.ok(eventData.perms.includes('ev'));
    }

    const clickService = lab.accessory.getService(Service.StatelessProgrammableSwitch);
    const clockwiseService = lab.accessory.getServiceById(
      Service.StatelessProgrammableSwitch,
      's200d-rotation-right'
    );
    const counterClockwiseService = lab.accessory.getServiceById(
      Service.StatelessProgrammableSwitch,
      's200d-rotation-left'
    );
    const labelService = lab.accessory.getService(Service.ServiceLabel);
    assert.ok(clockwiseService);
    assert.ok(counterClockwiseService);
    assert.ok(labelService);
    assert.ok(clickService.linkedServices.includes(labelService));
    assert.ok(clockwiseService.linkedServices.includes(labelService));
    assert.ok(counterClockwiseService.linkedServices.includes(labelService));

    const clickCharacteristic = clickService.getCharacteristic(Characteristic.ProgrammableSwitchEvent);
    const clockwiseCharacteristic = clockwiseService.getCharacteristic(Characteristic.ProgrammableSwitchEvent);
    const counterClockwiseCharacteristic = counterClockwiseService.getCharacteristic(Characteristic.ProgrammableSwitchEvent);
    const clickEvents = [];
    const clockwiseEvents = [];
    const counterClockwiseEvents = [];
    clickCharacteristic.on('change', (change) => clickEvents.push(change.newValue));
    clockwiseCharacteristic.on('change', (change) => clockwiseEvents.push(change.newValue));
    counterClockwiseCharacteristic.on('change', (change) => counterClockwiseEvents.push(change.newValue));

    lab.addEvent({ click_type: 'single_click' });
    lab.addEvent({ click_type: 'Rotation', rotation_degrees: 45 });
    lab.addEvent({ click_type: 'double_click' });
    lab.addEvent({ click_type: 'Rotation', rotation_degrees: -45 });
    await lab.button.checkStatus(clickCharacteristic);
    await lab.button.checkStatus(clickCharacteristic);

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
  } finally {
    await lab.close();
  }
});
