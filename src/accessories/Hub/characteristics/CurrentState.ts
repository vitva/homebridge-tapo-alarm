import {
  CharacteristicGetHandler,
  CharacteristicValue,
  Nullable
} from 'homebridge';

import { AccessoryThisType } from '..';
import { resolveAlarmState } from '../../../utils/alarmState';

const characteristic: {
  get: CharacteristicGetHandler;
} & AccessoryThisType = {
  get: async function (): Promise<Nullable<CharacteristicValue>> {
    const deviceInfo = await this.tpLink.getInfo();
    const alarmActive = resolveAlarmState(
      deviceInfo.in_alarm,
      this.lastAlarmState
    );

    // A confirmed clear state releases a previous HomeKit acknowledgement.
    if (alarmActive === false) {
      this.setAlarmAcknowledged(false);
    }

    if (alarmActive !== undefined) {
      this.lastAlarmState = alarmActive;
    }

    // Keep the characteristic cache in sync with direct HomeKit reads too.
    return this.updateHomeKitSecurityState(alarmActive);
  }
};

export default characteristic;
