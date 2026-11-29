import { PlatformAccessory, Logger } from 'homebridge';

import { ChildInfo } from '../../api/@types/ChildListInfo';
import HubAccessory, { HubContext } from '../Hub';
import TapoAccessory from '../../@types/TapoAccessory';
import Context from '../../@types/Context';
import Platform from '../../platform';

import StatusLowBattery from './characteristics/StatusLowBattery';

export enum Status {
  KeepOpen = 'keepOpen',
  Closed = 'close',
  Open = 'open'
}

export type AccessoryThisType = ThisType<{
  readonly hub: HubAccessory;
  readonly getInfo: () => Promise<ChildInfo>;
}>;

export default class ContactAccessory extends TapoAccessory {
  private interval?: NodeJS.Timeout;
  private lastEventUpdate = 0;
  private checking = false;
  private stopped = false;

  public get UUID() {
    return this.accessory.UUID.toString();
  }

  private getInfo() {
    return this.hub.getChildInfo(this.deviceInfo.device_id);
  }

  constructor(
    private readonly hub: HubAccessory,
    platform: Platform,
    accessory: PlatformAccessory<HubContext>,
    log: Logger,
    deviceInfo: ChildInfo
  ) {
    super(
      platform,
      accessory as unknown as PlatformAccessory<Context>,
      log,
      deviceInfo
    );

    this.accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(
        this.platform.Characteristic.Manufacturer,
        'TP-Link Technologies'
      )
      .setCharacteristic(this.platform.Characteristic.Model, this.model)
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.mac);

    const service =
      this.accessory.getService(this.platform.Service.ContactSensor) ||
      this.accessory.addService(this.platform.Service.ContactSensor);

    const characteristic = service.getCharacteristic(
      this.platform.Characteristic.ContactSensorState
    );

    service
      .getCharacteristic(this.platform.Characteristic.StatusLowBattery)
      .onGet(StatusLowBattery.get.bind(this));

    this.platform.api.on('shutdown', () => this.cleanup());
    void this.setup(characteristic);
  }

  private async setup(characteristic: any) {
    try {
      const init = await this.hub.getChildLogs(this.deviceInfo.device_id);
      if (this.stopped) {
        return;
      }

      const initEvent = init?.logs?.[0];
      this.lastEventUpdate =
        typeof initEvent?.timestamp === 'number' ? initEvent.timestamp : 0;
      characteristic.updateValue(
        this.statusToValue(initEvent?.event ?? Status.KeepOpen)
      );
    } catch (error) {
      this.log.warn('Unable to initialize Tapo contact sensor state:', error);
    }

    if (this.stopped) {
      return;
    }

    // Poll at a bounded interval; never recursively hammer the H100 after a
    // successful response.
    this.interval = setInterval(() => {
      void this.checkStatus(characteristic);
    }, 1000);
  }

  private async checkStatus(characteristic: any) {
    if (this.stopped || this.checking) {
      return;
    }

    this.checking = true;
    try {
      const response = await this.hub.getChildLogs(this.deviceInfo.device_id);
      if (this.stopped) {
        return;
      }

      const lastEvent = response?.logs?.[0];
      const timestamp = lastEvent?.timestamp;
      if (typeof timestamp === 'number' && timestamp > this.lastEventUpdate) {
        this.lastEventUpdate = timestamp;
        characteristic.updateValue(this.statusToValue(lastEvent.event));
      }
    } catch (error) {
      this.log.warn('Failed to check Tapo contact sensor updates:', error);
    } finally {
      this.checking = false;
    }
  }

  public cleanup() {
    this.stopped = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
  }

  private statusToValue(status: Status | string) {
    switch (status) {
      case Status.Open:
      case Status.KeepOpen:
        return this.platform.Characteristic.ContactSensorState
          .CONTACT_NOT_DETECTED;
      default:
        return this.platform.Characteristic.ContactSensorState.CONTACT_DETECTED;
    }
  }
}
