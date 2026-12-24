import { PlatformAccessory, Logger } from 'homebridge';

import { ChildInfo } from '../../api/@types/ChildListInfo';
import HubAccessory, { HubContext } from '../Hub';
import TapoAccessory from '../../@types/TapoAccessory';
import Context from '../../@types/Context';
import Platform from '../../platform';

export default class TemperatureHumidityAccessory extends TapoAccessory {
  private interval?: NodeJS.Timeout;
  private checking = false;
  private stopped = false;

  public get UUID() {
    return this.accessory.UUID.toString();
  }

  private getInfo(): Promise<ChildInfo> {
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

    const temperatureService =
      this.accessory.getService(this.platform.Service.TemperatureSensor) ||
      this.accessory.addService(this.platform.Service.TemperatureSensor);
    temperatureService.setCharacteristic(
      this.platform.Characteristic.Name,
      this.deviceInfo.nickname
    );

    const humidityService =
      this.accessory.getService(this.platform.Service.HumiditySensor) ||
      this.accessory.addService(this.platform.Service.HumiditySensor);
    humidityService.setCharacteristic(
      this.platform.Characteristic.Name,
      this.deviceInfo.nickname
    );

    temperatureService
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(async () => {
        const info = await this.getInfo();
        if (typeof info.current_temp !== 'number') {
          throw new this.platform.api.hap.HapStatusError(
            this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE
          );
        }
        return info.current_temp;
      });

    humidityService
      .getCharacteristic(this.platform.Characteristic.CurrentRelativeHumidity)
      .onGet(async () => {
        const info = await this.getInfo();
        if (typeof info.current_humidity !== 'number') {
          throw new this.platform.api.hap.HapStatusError(
            this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE
          );
        }
        return info.current_humidity;
      });

    temperatureService
      .getCharacteristic(this.platform.Characteristic.StatusLowBattery)
      .onGet(async () => this.getBatteryStatus());
    humidityService
      .getCharacteristic(this.platform.Characteristic.StatusLowBattery)
      .onGet(async () => this.getBatteryStatus());

    this.platform.api.on('shutdown', () => this.cleanup());
    void this.poll();
    this.interval = setInterval(() => {
      void this.poll();
    }, 60_000);
  }

  private async getBatteryStatus() {
    const info = await this.getInfo();
    return info.at_low_battery
      ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
      : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
  }

  private async poll() {
    if (this.stopped || this.checking) {
      return;
    }

    this.checking = true;
    try {
      const info = await this.getInfo();
      if (this.stopped) {
        return;
      }

      if (typeof info.current_temp === 'number') {
        this.accessory
          .getService(this.platform.Service.TemperatureSensor)
          ?.updateCharacteristic(
            this.platform.Characteristic.CurrentTemperature,
            info.current_temp
          );
      }

      if (typeof info.current_humidity === 'number') {
        this.accessory
          .getService(this.platform.Service.HumiditySensor)
          ?.updateCharacteristic(
            this.platform.Characteristic.CurrentRelativeHumidity,
            info.current_humidity
          );
      }

      const batteryStatus = info.at_low_battery
        ? this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
        : this.platform.Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL;
      this.accessory
        .getService(this.platform.Service.TemperatureSensor)
        ?.updateCharacteristic(
          this.platform.Characteristic.StatusLowBattery,
          batteryStatus
        );
      this.accessory
        .getService(this.platform.Service.HumiditySensor)
        ?.updateCharacteristic(
          this.platform.Characteristic.StatusLowBattery,
          batteryStatus
        );
    } catch (error: any) {
      this.log.debug(
        'Unable to update Tapo temperature/humidity sensor:',
        error?.message ?? error
      );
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
}
