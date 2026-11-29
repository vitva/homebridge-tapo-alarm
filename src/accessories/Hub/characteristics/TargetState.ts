import {
  CharacteristicGetHandler,
  CharacteristicValue,
  Nullable
} from 'homebridge';

import { AccessoryThisType } from '..';

const characteristic: {
  get: CharacteristicGetHandler;
} & AccessoryThisType = {
  get: async function (): Promise<Nullable<CharacteristicValue>> {
    // DISARM is exposed as the HomeKit action that stops the H100 siren.
    // The current state remains AWAY_ARM after the siren is stopped.
    return this.Characteristic.SecuritySystemTargetState.DISARM;
  }
};

export default characteristic;
