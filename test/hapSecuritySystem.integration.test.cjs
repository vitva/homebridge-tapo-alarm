/* eslint-env node */
const assert = require('node:assert/strict');
const http = require('node:http');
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

const configureHapStorage = require('./hap-storage.cjs');
const cleanupHapStorage = configureHapStorage(hap);
test.after(() => cleanupHapStorage());

const { Accessory, Categories, Characteristic, Service, uuid } = hap;
const HubAccessory = require('../src/accessories/Hub/index.ts').default;

function request(port, path, method = 'GET', body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers: payload ? {
        'Content-Type': 'application/hap+json',
        'Content-Length': Buffer.byteLength(payload)
      } : {}
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try {
          data = text ? JSON.parse(text) : undefined;
        } catch {
          data = text;
        }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('real HAP server exposes SecuritySystem and accepts HomeKit stop-siren write', async () => {
  const username = '02:00:00:00:10:06';
  const hapAccessory = new Accessory(
    'Virtual Tapo H100',
    uuid.generate('virtual-tapo-h100-hap-integration')
  );
  const commands = [];
  let reads = 0;
  let listeningResolve;
  let listeningReject;
  const listening = new Promise((resolve, reject) => {
    listeningResolve = resolve;
    listeningReject = reject;
  });
  const timeout = setTimeout(() => listeningReject(new Error('HAP server did not start listening')), 10000);
  hapAccessory.once('listening', (port) => listeningResolve(port));

  hapAccessory.context = {
    tpLink: {
      getInfo: async () => {
        reads += 1;
        return { in_alarm: true, in_alarm_source: 'virtual-camera' };
      },
      sendCommand: async (command) => {
        commands.push(command);
        return true;
      }
    },
    alarmAcknowledged: false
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

  let hub;
  try {
    hub = new HubAccessory(
      platform,
      hapAccessory,
      log,
      { model: 'H100 Virtual', mac: username, type: 'HUB' }
    );

    await hapAccessory.publish({
      username,
      pincode: '031-45-154',
      category: Categories.SWITCH,
      port: 0,
      bind: '127.0.0.1',
      addIdentifyingMaterial: false
    }, true);
    const port = await listening;
    clearTimeout(timeout);
    // Keep this disposable loopback test server open to unauthenticated HAP
    // requests even on older/newer HAP-NodeJS implementations.
    hapAccessory._server.allowInsecureRequest = true;
    assert.equal(hapAccessory._server.allowInsecureRequest, true);
    assert.equal(
      hapAccessory.getService(Service.SecuritySystem)
        .getCharacteristic(Characteristic.SecuritySystemTargetState)
        .props.adminOnlyAccess,
      undefined
    );

    const database = await request(port, '/accessories');
    assert.equal(database.status, 200);
    assert.ok(Array.isArray(database.data.accessories));

    const accessoryData = database.data.accessories.find((item) => item.aid === 1);
    assert.ok(accessoryData, 'HAP accessory database contains the virtual H100');

    const securityService = accessoryData.services.find(
      (service) => service.type === uuid.toShortForm(Service.SecuritySystem.UUID)
    );
    assert.ok(securityService, `SecuritySystem service is exposed over HAP (expected ${uuid.toShortForm(Service.SecuritySystem.UUID)}; received ${accessoryData.services.map((service) => service.type).join(', ')})`);

    const currentCharacteristic = securityService.characteristics.find(
      (item) => item.type === uuid.toShortForm(Characteristic.SecuritySystemCurrentState.UUID)
    );
    const targetCharacteristic = securityService.characteristics.find(
      (item) => item.type === uuid.toShortForm(Characteristic.SecuritySystemTargetState.UUID)
    );
    assert.ok(currentCharacteristic, 'CurrentState characteristic is exposed');
    assert.ok(targetCharacteristic, 'TargetState characteristic is exposed');
    assert.ok(targetCharacteristic.perms.includes('pw'), 'TargetState is writable');
    assert.ok(currentCharacteristic.perms.includes('ev'), 'CurrentState supports events');
    assert.deepEqual(
      targetCharacteristic['valid-values'],
      [Characteristic.SecuritySystemTargetState.DISARM]
    );

    const currentRead = await request(
      port,
      `/characteristics?id=1.${currentCharacteristic.iid}`
    );
    assert.equal(currentRead.status, 200);
    assert.equal(
      currentRead.data.characteristics[0].value,
      Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
    );

    // HAP intentionally refuses writes from an unpaired HTTP client, even
    // when insecure reads are enabled. Dispatch the same parsed HAP write
    // request through the real server's SET_CHARACTERISTICS event, which is
    // the event emitted by its authenticated HTTP handler after pairing.
    const stopWrite = await new Promise((resolve, reject) => {
      const handled = hapAccessory._server.emit(
        'set-characteristics',
        {},
        {
          characteristics: [{
            aid: 1,
            iid: targetCharacteristic.iid,
            value: Characteristic.SecuritySystemTargetState.DISARM
          }]
        },
        (error, response) => {
          if (error) {
            reject(error);
          } else {
            resolve(response);
          }
        }
      );
      assert.equal(handled, true, 'HAP server has the accessory write handler registered');
    });
    assert.ok(stopWrite);
    assert.deepEqual(commands, ['stopAlarm']);
    assert.equal(hapAccessory.context.alarmAcknowledged, true);

    const currentAfterStop = await request(
      port,
      `/characteristics?id=1.${currentCharacteristic.iid}`
    );
    assert.equal(currentAfterStop.status, 200);
    assert.equal(
      currentAfterStop.data.characteristics[0].value,
      Characteristic.SecuritySystemCurrentState.AWAY_ARM
    );
    assert.ok(reads >= 1);
  } finally {
    clearTimeout(timeout);
    hub?.cleanup();
    await hapAccessory.unpublish();
    Accessory.cleanupAccessoryData(username);
  }
});
