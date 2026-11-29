import TPLink from '../api/TPLink';

interface Context {
  name: string;
  tpLink: TPLink;
  child: false;
  deviceId?: string;
  model?: string;
  deviceType?: string;
  /** Persisted HomeKit acknowledgement of the current H100 siren alarm. */
  alarmAcknowledged?: boolean;
}

export default Context;
