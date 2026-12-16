import type { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';

export type UiProxyTraceEvent =
  | { stage: 'client-body-complete' | 'client-request-aborted' | 'upstream-request-written' | 'upstream-error' }
  | { stage: 'upstream-response-headers'; status: number | null };

/** Observe the disposable smoke runner only. Never log URLs, headers, bodies or errors. */
export function traceUiProxyExchange(
  incoming: Pick<EventEmitter, 'once'>,
  upstream: Pick<EventEmitter, 'once'>,
  record: (event: UiProxyTraceEvent) => void,
) {
  incoming.once('end', () => record({ stage: 'client-body-complete' }));
  incoming.once('aborted', () => record({ stage: 'client-request-aborted' }));
  upstream.once('finish', () => record({ stage: 'upstream-request-written' }));
  upstream.once('response', (response: IncomingMessage) => {
    record({ stage: 'upstream-response-headers', status: response.statusCode ?? null });
  });
  upstream.once('error', () => record({ stage: 'upstream-error' }));
}
