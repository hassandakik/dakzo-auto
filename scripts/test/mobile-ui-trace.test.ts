import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { traceUiProxyExchange } from '../mobile-ui-trace.ts';

test('UI smoke trace distinguishes a forwarded request from a server response', () => {
  const incoming = new EventEmitter();
  const upstream = new EventEmitter();
  const events: object[] = [];
  traceUiProxyExchange(incoming, upstream, event => events.push(event));
  incoming.emit('end');
  upstream.emit('finish');
  assert.deepEqual(events, [
    { stage: 'client-body-complete' },
    { stage: 'upstream-request-written' },
  ]);
  upstream.emit('response', { statusCode: 200, headers: { authorization: 'not-loggable' } });
  assert.deepEqual(events.at(-1), { stage: 'upstream-response-headers', status: 200 });
});

test('upstream errors emit only a fixed stage, never raw errors or request data', () => {
  const incoming = new EventEmitter();
  const upstream = new EventEmitter();
  const events: object[] = [];
  traceUiProxyExchange(incoming, upstream, event => events.push(event));
  incoming.emit('aborted', { body: 'not-loggable' });
  upstream.emit('error', new Error('not-loggable'));
  assert.deepEqual(events, [
    { stage: 'client-request-aborted' },
    { stage: 'upstream-error' },
  ]);
});
