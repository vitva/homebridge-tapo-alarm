import { PlatformAccessory, Logger } from 'homebridge';

import { ChildInfo } from '../../api/@types/ChildListInfo';
import HubAccessory, { HubContext } from '../Hub';
import TapoAccessory from '../../@types/TapoAccessory';
import Context from '../../@types/Context';
import Platform from '../../platform';

import StatusLowBattery from './characteristics/StatusLowBattery';
import StatusActive from './characteristics/StatusActive';

export type AccessoryThisType = ThisType<{
  readonly hub: HubAccessory;
  readonly getInfo: () => Promise<ChildInfo>;
}>;

type State = {
  detected: boolean;
  active: boolean;
};

export default class MotionSensorAccessory extends TapoAccessory {
  private interval?: NodeJS.Timeout;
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
      this.accessory.getService(this.platform.Service.MotionSensor) ||
      this.accessory.addService(this.platform.Service.MotionSensor);

    const motionDetected = service.getCharacteristic(
      this.platform.Characteristic.MotionDetected
    );
    const isActive = service
      .getCharacteristic(this.platform.Characteristic.StatusActive)
      .onGet(StatusActive.get.bind(this));

    service
      .getCharacteristic(this.platform.Characteristic.StatusLowBattery)
      .onGet(StatusLowBattery.get.bind(this));

    const checkStatus = async (initStatus?: State) => {
      if (this.stopped || this.checking) {
        return;
      }

      this.checking = true;
      try {
        if (initStatus) {
          motionDetected.updateValue(initStatus.detected);
          isActive.updateValue(initStatus.active);
        }

        const response = await this.getInfo();
        if (this.stopped) {
          return;
        }

        if (!response || typeof response.detected !== 'boolean') {
          this.log.warn('Tapo motion sensor state is unavailable.');
          return;
        }

        motionDetected.updateValue(response.detected);
      } catch (error) {
        this.log.warn('Failed to check Tapo motion sensor updates:', error);
      } finally {
        this.checking = false;
      }
    };

    this.platform.api.on('shutdown', () => this.cleanup());
    void this.setup(checkStatus);
  }

  private async setup(callback: (state?: State) => Promise<void>) {
    try {
      const init = await this.getInfo();
      if (this.stopped) {
        return;
      }

      if (init && typeof init.detected === 'boolean') {
        await callback({
          detected: init.detected,
          active: init.status === 'online'
        });
      } else {
        this.log.warn('Unable to initialize Tapo motion sensor state.');
      }
    } catch (error) {
      this.log.warn('Unable to initialize Tapo motion sensor:', error);
    }

    if (!this.stopped) {
      // One-second polling is sufficient for motion updates and avoids a
      // five-millisecond timer repeatedly reading the same cached response.
      this.interval = setInterval(() => {
        void callback();
      }, 1000);
    }
  }

  public cleanup() {
    this.stopped = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
  }
}
