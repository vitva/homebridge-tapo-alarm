import {
  PlatformAccessory,
  Logger,
  Characteristic as CharInstance
} from 'homebridge';

import DeviceInfo from '../../api/@types/DeviceInfo';
import TapoAccessory from '../../@types/TapoAccessory';
import Context from '../../@types/Context';
import TPLink from '../../api/TPLink';
import Platform from '../../platform';
import {
  resolveAlarmState,
  resolveHomeKitSecurityState
} from '../../utils/alarmState';
import { createH100SirenStopHandler } from '../../utils/h100Siren';

import CurrentState from './characteristics/CurrentState';
import TargetState from './characteristics/TargetState';

export type AccessoryThisType = ThisType<{
  readonly Characteristic: typeof import('homebridge').Characteristic;
  readonly tpLink: TPLink;
  readonly log: Logger;
  readonly mac: string;
  lastAlarmState?: boolean;
  alarmAcknowledged: boolean;
  setAlarmAcknowledged(value: boolean): void;
  updateHomeKitSecurityState(alarmActive: boolean | undefined): number;
}>;

export interface HubContext {
  name: string;
  child: true;
  parent: string;
  deviceId?: string;
  model?: string;
  deviceType?: string;
}

export default class HubAccessory extends TapoAccessory {
  private readonly Characteristic = this.platform.Characteristic;

  private readonly currentChar: CharInstance;
  private readonly targetChar: CharInstance;
  private alarmPollTimer?: NodeJS.Timeout;
  private alarmPollPromise?: Promise<void>;
  private readonly stopH100Siren: () => Promise<void>;
  public lastAlarmState?: boolean;
  public alarmAcknowledged = false;

  public get UUID() {
    return this.accessory.UUID.toString();
  }

  public async getChildDevices() {
    const response = await this.tpLink.sendCommand('childDeviceList');
    return response.child_device_list;
  }

  public async getChildInfo(childId: string) {
    return this.tpLink.getChildInfo(childId);
  }

  public async getChildLogs(childId: string) {
    const response = await this.tpLink.sendHubCommand(
      'getTriggerLogs',
      childId,
      childId
    );
    return response?.responseData?.result;
  }

  constructor(
    platform: Platform,
    accessory: PlatformAccessory<Context>,
    log: Logger,
    deviceInfo: DeviceInfo
  ) {
    super(platform, accessory, log, deviceInfo);

    this.alarmAcknowledged = accessory.context.alarmAcknowledged === true;
    this.stopH100Siren = createH100SirenStopHandler(
      () => this.tpLink.sendCommand('stopAlarm'),
      this.log
    );

    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(
        this.Characteristic.Manufacturer,
        'TP-Link Technologies'
      )
      .setCharacteristic(this.Characteristic.Model, this.model)
      .setCharacteristic(this.Characteristic.SerialNumber, this.mac);

    const service =
      this.accessory.getService(this.platform.Service.SecuritySystem) ||
      this.accessory.addService(this.platform.Service.SecuritySystem);

    this.currentChar = service
      .getCharacteristic(this.Characteristic.SecuritySystemCurrentState)
      .onGet(CurrentState.get.bind(this));

    const targetCharacteristic = service.getCharacteristic(
      this.Characteristic.SecuritySystemTargetState
    );
    // Set a valid initial value before restricting validValues to DISARM.
    // HAP validates the current value when characteristic props are applied.
    targetCharacteristic.updateValue(
      this.Characteristic.SecuritySystemTargetState.DISARM
    );
    this.targetChar = targetCharacteristic
      .setProps({
        // Expose only DISARM in HomeKit. The plugin does not implement
        // arming/disarming of the Tapo hub; this write only stops its siren.
        validValues: [this.Characteristic.SecuritySystemTargetState.DISARM],
      })
      .onGet(TargetState.get.bind(this))
      .onSet(async () => {
        await this.stopH100Siren();
        // A successful stop command acknowledges this alarm in HomeKit. Keep
        // that acknowledgement until H100 reports a clear state, so a stale
        // in_alarm=true response cannot immediately re-trigger the UI.
        this.setAlarmAcknowledged(true);
        this.updateHomeKitSecurityState(false);
        await this.pollAlarmState();
        this.targetChar.updateValue(
          this.Characteristic.SecuritySystemTargetState.DISARM
        );
      });

    this.targetChar.updateValue(
      this.Characteristic.SecuritySystemTargetState.DISARM
    );

    // The HomeKit alarm is presented as armed at all times unless H100
    // reports an active, unacknowledged alarm. Camera privacy modes do not
    // change this state.
    this.currentChar.updateValue(
      this.Characteristic.SecuritySystemCurrentState.AWAY_ARM
    );

    this.startAlarmStatePolling();
    this.platform.api.on('shutdown', () => this.cleanup());
  }

  /**
   * Persist the stop acknowledgement across Homebridge restarts. It is cleared
   * only after H100 explicitly reports in_alarm=false.
   */
  public setAlarmAcknowledged(value: boolean) {
    if (this.alarmAcknowledged === value) {
      return;
    }

    this.alarmAcknowledged = value;
    this.accessory.context = {
      ...this.accessory.context,
      alarmAcknowledged: value
    };

    try {
      this.platform.api.updatePlatformAccessories([this.accessory]);
    } catch (error: any) {
      this.log.warn(
        'Unable to persist H100 alarm acknowledgement:',
        error?.message ?? error
      );
    }
  }

  public updateHomeKitSecurityState(alarmActive: boolean | undefined): number {
    const visibleAlarm = alarmActive === true && !this.alarmAcknowledged;
    const state = resolveHomeKitSecurityState(visibleAlarm, {
      awayArm: this.Characteristic.SecuritySystemCurrentState.AWAY_ARM,
      alarmTriggered: this.Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
    });
    this.currentChar.updateValue(state);
    return state;
  }

  private startAlarmStatePolling() {
    void this.pollAlarmState();
    this.alarmPollTimer = setInterval(() => {
      void this.pollAlarmState();
    }, 1000);
  }

  /**
   * All callers share an in-flight poll. A HomeKit stop action can await the
   * current poll or start a fresh one immediately after stop_alarm completes.
   */
  private pollAlarmState(): Promise<void> {
    if (this.alarmPollPromise) {
      return this.alarmPollPromise;
    }

    const poll = this.readAlarmState();
    this.alarmPollPromise = poll;
    void poll.then(
      () => {
        if (this.alarmPollPromise === poll) {
          this.alarmPollPromise = undefined;
        }
      },
      () => {
        if (this.alarmPollPromise === poll) {
          this.alarmPollPromise = undefined;
        }
      }
    );

    return poll;
  }

  private async readAlarmState(): Promise<void> {
    try {
      const deviceInfo = await this.tpLink.getInfo();
      // An omitted alarm flag is unknown, not a confirmed alarm-clear event.
      const alarmActive = resolveAlarmState(
        deviceInfo.in_alarm,
        this.lastAlarmState
      );
      if (alarmActive === undefined) {
        this.log.debug('H100 alarm state is unavailable; keeping the last known state.');
        return;
      }

      if (alarmActive === false) {
        this.setAlarmAcknowledged(false);
      }

      if (this.lastAlarmState !== alarmActive) {
        this.lastAlarmState = alarmActive;
        this.updateHomeKitSecurityState(alarmActive);
        this.log.info(
          'H100 alarm state:',
          alarmActive ? 'TRIGGERED' : 'cleared',
          '| source:',
          deviceInfo.in_alarm_source ?? 'unknown'
        );
      }
    } catch (error: any) {
      this.log.debug(
        'Unable to poll H100 alarm state:',
        error?.message ?? error
      );
    }
  }

  public cleanup() {
    if (this.alarmPollTimer) {
      clearInterval(this.alarmPollTimer);
      this.alarmPollTimer = undefined;
    }
  }
}
