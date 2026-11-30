/* eslint-env node */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Keep HAP-NodeJS integration-test persistence out of the test runner's
 * working directory. HAP otherwise creates a ./persist directory, which
 * can be mistaken for plugin data written outside Homebridge storage.
 */
module.exports = function configureHapStorage(hap) {
  const storagePath = fs.mkdtempSync(
    path.join(os.tmpdir(), 'homebridge-tapo-alarm-hap-')
  );

  hap.HAPStorage.setCustomStoragePath(storagePath);

  return () => {
    fs.rmSync(storagePath, { recursive: true, force: true });
  };
};
