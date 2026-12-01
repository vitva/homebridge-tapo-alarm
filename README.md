# Homebridge Tapo Alarm & Buttons

[![verified-by-homebridge](https://img.shields.io/badge/homebridge-verified-blueviolet?color=%23491F59&style=flat)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

[![Build and Lint](https://github.com/vitva/homebridge-tapo-alarm/actions/workflows/build.yml/badge.svg)](https://github.com/vitva/homebridge-tapo-alarm/actions/workflows/build.yml)
[![CodeQL](https://github.com/vitva/homebridge-tapo-alarm/actions/workflows/codeql-analysis.yml/badge.svg)](https://github.com/vitva/homebridge-tapo-alarm/actions/workflows/codeql-analysis.yml)

Independent Tapo integration project for [Homebridge](https://github.com/homebridge/homebridge).

This project is derived from the archived [`homebridge-tp-link-tapo`](https://github.com/RaresAil/homebridge-tp-link-tapo) codebase, originally created by [Nicolae Rares Ailincai](https://github.com/RaresAil) and later maintained by [Kevin Hillinger](https://github.com/kevinhillinger).

|  |  |
|---------|-------------|
| npm Package | `homebridge-tapo-alarm-buttons` |
| Platform Name | `HomebridgeTapoAlarm` |
| | |

## Project goals

- Preserve Tapo H100 and physical S200 button support.
- Report the H100 alarm state to HomeKit while leaving physical arming/disarming under Tapo app control.
- Expose only `DISARM` as the HomeKit target action; writing it sends the H100 `stop_alarm` command to silence an active siren, without changing the hub's physical arming mode.
- Improve alarm-state polling and reliability while preserving upstream functionality.

### What makes this plugin distinct

This project retains the supported Tapo accessory types from its archived upstream codebase and adds focused HomeKit integration for Tapo security controls:

- H100 alarm telemetry is exposed as a HomeKit Security System. The HomeKit `DISARM` action sends only the H100 `stop_alarm` command; it does not change the hub's physical arming mode or camera privacy settings.
- S200B and S200D button events are exposed as Stateless Programmable Switch events, including the two S200D rotation directions.
- H100 discovery, alarm handling, and child-device requests include retry, state-preservation, and concurrency protections covered by automated tests.

The archived upstream `homebridge-tp-link-tapo` project is itself listed among Homebridge's verified plugins and already supports the H100 hub and S200 button. This repository is a maintained derivative, not an unrelated replacement. Its additional work includes explicit H100 alarm-state semantics and safe `stop_alarm` handling, S200D clockwise/counter-clockwise event services, event-log cursor and ordering protections, serialized H100 requests, and an automated virtual HomeKit test suite. Because the upstream verified plugin covers overlapping device types, any Verified request for this package should be submitted transparently as a request to replace or continue the existing verified integration, with the Homebridge maintainers deciding whether the improvements justify that change. The upstream origin and all required attribution are retained in this repository and its `NOTICE` file.

### H100 alarm-state semantics

- The plugin reports the hub's live `in_alarm` flag. It does not infer an alarm from arming mode or from ringtone playback alone.
- `in_alarm` and `in_alarm_source` describe an alarm that is active now; the H100 does not expose a local history of past alarm events.
- If the hub omits `in_alarm` in a response, the plugin keeps the last known state rather than treating missing telemetry as an alarm-clear event.
- When `in_alarm` is true, HomeKit reports `ALARM_TRIGGERED`; when it is false or has never been reported, HomeKit presents the system as `AWAY_ARM`. Camera privacy modes do not change this presentation.
- Selecting the HomeKit `DISARM` target sends only `stop_alarm`. It does not send `play_alarm` and does not change the H100's physical arming mode. After H100 accepts the stop command, HomeKit immediately returns to `AWAY_ARM`. The plugin persists this acknowledgement and suppresses stale `in_alarm=true` telemetry until H100 explicitly reports `in_alarm=false`; a later alarm transition can then trigger HomeKit again.
- The current implementation samples `in_alarm` locally once per second; it does not use a push-event subscription. This is best-effort detection, so an alarm state that begins and clears between polls can be missed.
- HomeKit stop requests are deduplicated while one is in flight. A failed or negative response is reported to Homebridge/HomeKit and can be retried; after success, the plugin immediately refreshes H100 telemetry.
- H100 requests have a 15-second network timeout. Commands to the same hub, including child-device requests, share one request lock so secure-session state is not used by overlapping requests.
- The `in_alarm` flag is not guaranteed to stay true for the full ringtone playback time when the alarm duration is `Once`; do not treat audio playback duration as the alarm-state duration.

### S200 button events

- S200 single-click and double-click events are exposed through one HomeKit Stateless Programmable Switch service.
- On S200D, clockwise and counter-clockwise rotation are exposed as two additional Stateless Programmable Switch services, linked to the same accessory using HomeKit Service Labels.
- These are event triggers, not stateful switches: they do not remain on or off after an event.
- The plugin requests the 20 most recent H100 trigger-log entries and emits every unseen event in chronological order, using the unique log ID as its cursor. This avoids collapsing multiple events between polls and distinguishes events that share a timestamp.
- The event cursor is initialized from the current log so old events are not replayed after Homebridge starts. If the initial log request fails, the first successful response establishes the baseline.
- Event delivery remains best-effort and depends on the H100 retaining its trigger log entries until the next successful poll. The plugin polls once per second; it cannot recover events the hub no longer returns.

This is an independent derivative project and is not affiliated with TP-Link.

## Installation

Install through Homebridge UI or with `npm install -g homebridge-tapo-alarm-buttons`.

> CHILD BRIDGE: While not required, install this plugin as a Child Bridge for the best performance. Most of the time the response time between the app and the device is 80ms. With the official app, response times were 1-2 seconds.

### Current device types

- Socket/Outlet (For devices with power measurement, they have a contact sensor, open means the current is > 0 and closed is 0)
- Hub (As alarm)
- Button S200 / S200D
- Contact Sensor (T110)
- Light Bulb
- LED Strip

For other device type just open a issue.

### Config

You can add multiple devices bulbs with a single platform.

```json
{
  "platforms": [
    {
      "platform": "HomebridgeTapoAlarm",
      "name": "Tapo Alarm",
      "email": "tplink-account-email",
      "password": "tplink-account-password",
      "addresses": [
        {
          "value": "192.168.1.100",
          "type": "IP"
        }
      ]
    }
  ]
}
```

## Device visibility

The Homebridge settings page includes a device list with an individual visibility switch for each discovered Tapo device. Turn off **In HomeKit** to keep a device out of this plugin's HomeKit bridge while leaving H100 discovery and control available. Visibility is stored by the stable Homebridge accessory UUID and survives restarts and device rediscovery.

The custom settings page also contains the Tapo account and H100 address fields; use its **Save settings** button to apply connection and visibility changes.

## Development

Run the fully virtual alarm-state and S200 button tests with:

```bash
npm test
```

The S200 integration tests instantiate the plugin's real `ButtonAccessory`, feed it a virtual H100 event log, and expose its services through a real loopback HAP-NodeJS server. They verify S200B single/double clicks, S200D click and both rotation directions, HomeKit service labels and event delivery, event ordering, duplicate suppression, and shutdown behavior. No physical H100/S200, Tapo account, access to the Tapo network, iPhone, manual pairing, or changes to a running Homebridge instance are required. The wider suite also covers missing alarm telemetry, HomeKit alarm-state transitions, the HomeKit DISARM-to-H100 stop path, stop responses/retries, concurrent stop requests, serialized child-device commands, safe IP/MAC discovery, startup baselines, same-timestamp entries, repeated events, and invalid timestamps. GitHub Actions tests the plugin against Homebridge 1.11 and 2.5 on Node.js 22, 24, and 26, including both CommonJS and ESM entry points.

## Credits

- [Kevin Hillinger](https://github.com/kevinhillinger) - upstream plugin maintainer
- [Nicolae Rares Ailincai](https://github.com/RaresAil) - original author of the [`homebridge-tp-link-tapo`](https://github.com/RaresAil/homebridge-tp-link-tapo) plugin, which this plugin is derived from (*He is not affiliated nor contributes to this plugin*)
