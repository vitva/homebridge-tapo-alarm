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

import CurrentState from './characteristics/CurrentState';
import TargetState from './characteristics/TargetState';

export type AccessoryThisType = ThisType<{
  readonly Characteristic: typeof import('homebridge').Characteristic;
  readonly tpLink: TPLink;
  readonly log: Logger;
  readonly mac: string;
  lastAlarmState?: boolean;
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
  private alarmPollInFlight = false;
  private sirenStopInFlight = false;
  public lastAlarmState?: boolean;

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

    this.targetChar = service
      .getCharacteristic(this.Characteristic.SecuritySystemTargetState)
      .setProps({
        // Expose only DISARM in HomeKit. The plugin does not implement
        // arming/disarming of the Tapo hub; this write only stops its siren.
        validValues: [this.Characteristic.SecuritySystemTargetState.DISARM],
      })
      .onGet(TargetState.get.bind(this))
      .onSet(async () => {
        await this.stopH100Siren();
        this.targetChar.updateValue(
          this.Characteristic.SecuritySystemTargetState.DISARM
        );
      });

    this.targetChar.updateValue(
      this.Characteristic.SecuritySystemTargetState.DISARM
    );

    // The HomeKit alarm is presented as armed at all times unless H100
    // reports an active alarm. Camera privacy modes do not change this state.
    this.currentChar.updateValue(
      this.Characteristic.SecuritySystemCurrentState.AWAY_ARM
    );

    this.startAlarmStatePolling();
    this.platform.api.on('shutdown', () => this.cleanup());
  }

  private async stopH100Siren() {
    if (this.sirenStopInFlight) {
      return;
    }

    this.sirenStopInFlight = true;
    try {
      // This is the H100 stop_alarm command, not an arm/disarm command.
      // The hub's security mode remains managed by the Tapo app.
      const result = await this.tpLink.sendCommand('stopAlarm');
      if (!result) {
        throw new Error('H100 did not confirm the stop_alarm command');
      }

      this.log.info('Siren stop command sent to Tapo H100 from HomeKit.');
    } catch (error: any) {
      this.log.error(
        'Failed to stop Tapo H100 siren from HomeKit:',
        error?.message ?? error
      );
      throw error;
    } finally {
      this.sirenStopInFlight = false;
    }
  }

  private startAlarmStatePolling() {
    void this.pollAlarmState();
    this.alarmPollTimer = setInterval(() => {
      void this.pollAlarmState();
    }, 1000);
  }

  private async pollAlarmState() {
    if (this.alarmPollInFlight) {
      return;
    }

    this.alarmPollInFlight = true;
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

      if (this.lastAlarmState !== alarmActive) {
        this.lastAlarmState = alarmActive;
        this.currentChar.updateValue(
          resolveHomeKitSecurityState(alarmActive, {
            awayArm: this.Characteristic.SecuritySystemCurrentState.AWAY_ARM,
            alarmTriggered: this.Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED
          })
        );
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
    } finally {
      this.alarmPollInFlight = false;
    }
  }

  public cleanup() {
    if (this.alarmPollTimer) {
      clearInterval(this.alarmPollTimer);
      this.alarmPollTimer = undefined;
    }
  }
}
