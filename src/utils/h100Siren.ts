import { Logger } from 'homebridge';

/**
 * Creates a HomeKit siren-stop action for the H100.
 * Concurrent writes share one request, and failed requests remain retryable.
 */
export function createH100SirenStopHandler(
  sendStopCommand: () => Promise<unknown>,
  log: Pick<Logger, 'info' | 'error'>
): () => Promise<void> {
  let inFlight: Promise<void> | undefined;

  return (): Promise<void> => {
    if (inFlight) {
      return inFlight;
    }

    const request = Promise.resolve()
      .then(sendStopCommand)
      .then((result) => {
        if (!result) {
          throw new Error('H100 did not confirm the stop_alarm command');
        }

        log.info('Siren stop command sent to Tapo H100 from HomeKit.');
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : error;
        log.error('Failed to stop Tapo H100 siren from HomeKit:', message);
        throw error;
      })
      .finally(() => {
        if (inFlight === request) {
          inFlight = undefined;
        }
      });

    inFlight = request;
    return request;
  };
}
