import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AdapterError } from '../src/adapter/contracts.ts';
import type { AdapterProbeCommand, AdapterSerialPort, ReportedAdapterIdentity } from '../src/adapter/contracts.ts';
import { identifyAdapter, openAdapterChannel } from '../src/adapter/serial-channel.ts';

const identity = (): ReportedAdapterIdentity => ({ manufacturer: 'OBD Solutions, LLC', model: 'OBDLink CX', firmware: '5.6.19', software: '1.1.3' });
const code = (expected: string) => (error: unknown) => error instanceof AdapterError && error.code === expected && error.message === expected;
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; }
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const ascii = (text: string): Uint8Array => Uint8Array.from([...text].map(character => character.charCodeAt(0)));
const text = (bytes: Uint8Array): string => String.fromCharCode(...bytes);
const replies: Record<AdapterProbeCommand, string> = {
  ATZ: 'ELM327 v1.4b\r>',
  ATE0: 'ATE0\r\rOK\r>',
  ATL0: 'OK\r>',
  ATI: 'ELM327 v1.4b\r>',
  STI: 'STN2310 v5.6.19\r>',
  STDI: 'OBDLink CX r1.0.0\r>',
};

class FakePort implements AdapterSerialPort {
  identity = identity();
  writes: Uint8Array[] = [];
  closeCalls = 0;
  unsubscribeCalls = 0;
  unwatchCalls = 0;
  onWrite: (bytes: Uint8Array) => Promise<void> | void = () => {};
  onSubscribe: () => Promise<void> | void = () => {};
  onClose: () => Promise<void> | void = () => {};
  onUnsubscribe: () => Promise<void> | void = () => {};
  private receive: ((bytes: Uint8Array) => void) | null = null;
  private receiveError: ((error: unknown) => void) | null = null;
  private disconnectListeners = new Set<() => void>();
  async write(bytes: Uint8Array): Promise<void> { this.writes.push(bytes.slice()); await this.onWrite(bytes); }
  async subscribe(onBytes: (bytes: Uint8Array) => void, onError: (error: unknown) => void): Promise<() => Promise<void>> {
    this.receive = onBytes; this.receiveError = onError; await this.onSubscribe();
    return async () => { this.unsubscribeCalls++; await this.onUnsubscribe(); };
  }
  onDisconnected(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => { this.unwatchCalls++; this.disconnectListeners.delete(listener); };
  }
  async close(): Promise<void> { this.closeCalls++; await this.onClose(); }
  emit(value: string | Uint8Array): void { this.receive?.(typeof value === 'string' ? ascii(value) : value); }
  fail(error: unknown): void { this.receiveError?.(error); }
  loseConnection(): void { for (const listener of [...this.disconnectListeners]) listener(); }
  answer(overrides: Partial<Record<AdapterProbeCommand, string>> = {}): void {
    let incoming = '';
    this.onWrite = bytes => {
      incoming += text(bytes);
      const end = incoming.indexOf('\r');
      if (end < 0) return;
      const command = incoming.slice(0, end) as AdapterProbeCommand;
      incoming = incoming.slice(end + 1);
      assert.equal(incoming, '', 'No second command may share a transmission.');
      this.emit(overrides[command] ?? replies[command]);
    };
  }
}

test('CX identity is checked before UART, then the exact adapter-only handshake is serialized', async () => {
  const port = new FakePort(); port.answer();
  const { channel, identity: result } = await identifyAdapter(port);
  assert.deepEqual(port.writes.map(text), ['ATZ\r', 'ATE0\r', 'ATL0\r', 'ATI\r', 'STI\r', 'STDI\r']);
  assert.ok(port.writes.every(bytes => bytes.length > 0 && bytes.length <= 20));
  assert.deepEqual(result, { model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware: '5.6.19', bluetoothFirmware: '1.1.3', chip: 'STN2310', hardwareRevision: '1.0.0', elmCompatibility: 'ELM327 v1.4b' });
  await channel.close(); assert.equal(port.closeCalls, 1); assert.equal(port.unsubscribeCalls, 1);
});

test('missing, unrelated and malformed reported identities cannot transmit even a reset', async () => {
  const cases: [Partial<ReportedAdapterIdentity>, string][] = [
    [{ model: 'OBDLink MX+' }, 'unsupported_adapter'],
    [{ model: null }, 'identity_invalid'],
    [{ manufacturer: null }, 'identity_invalid'],
    [{ manufacturer: 'Another Company LLC' }, 'unsupported_adapter'],
    [{ model: 'OBDLink CX\r0100' }, 'identity_invalid'],
    [{ manufacturer: 'OBD Solutions, LLC\u0000' }, 'identity_invalid'],
    [{ model: 'OBDLink CX' + ' '.repeat(200) }, 'identity_invalid'],
  ];
  for (const [change, expected] of cases) {
    const port = new FakePort(); port.identity = { ...identity(), ...change }; port.answer();
    await assert.rejects(identifyAdapter(port), code(expected));
    assert.equal(port.writes.length, 0); assert.equal(port.closeCalls, 1);
  }
});

test('firmware may be absent from DIS but must be supplied by a validated CX interpreter', async () => {
  const port = new FakePort();
  port.identity = { manufacturer: ' obd solutions llc ', model: ' obdlink cx ', firmware: null, software: null };
  port.answer({ STI: 'STN2310 v05.06.019\r>', STDI: 'OBDLink CX r01.02\r>' });
  const result = await identifyAdapter(port);
  assert.equal(result.identity.firmware, '5.6.19'); assert.equal(result.identity.hardwareRevision, '1.2');
  assert.equal(result.identity.bluetoothFirmware, null);
  await result.channel.close();
});

test('DIS firmware and modem revisions are bounded and firmware must agree with STI', async () => {
  for (const change of [{ firmware: '5.6.20' }, { firmware: '' }, { firmware: '5.6.19-extra' }, { firmware: '5.6.19\r>' }, { software: '1.1.3\n' }]) {
    const port = new FakePort(); port.identity = { ...identity(), ...change }; port.answer();
    await assert.rejects(identifyAdapter(port), code('identity_invalid'));
    assert.equal(port.closeCalls, 1);
  }
  const equivalent = new FakePort(); equivalent.identity.firmware = '05.06.019'; equivalent.answer();
  const result = await identifyAdapter(equivalent); assert.equal(result.identity.firmware, '5.6.19'); await result.channel.close();
});

test('interpreter and hardware responses must each identify CX, with exactly one canonical value', async () => {
  const cases: [Partial<Record<AdapterProbeCommand, string>>, string][] = [
    [{ STI: 'STN2256 v5.6.19\r>' }, 'unsupported_adapter'],
    [{ STI: 'STN2310 v5.6.19\rSTN2256 v5.6.19\r>' }, 'identity_invalid'],
    [{ STI: 'STN2310 v5.6.19 extra\r>' }, 'identity_invalid'],
    [{ STDI: 'OBDLink MX+ r1.0.0\r>' }, 'identity_invalid'],
    [{ STDI: 'OBDLink CX r1.0.0\rOBDLink MX+ r1.0.0\r>' }, 'identity_invalid'],
    [{ STDI: 'OBDLink CX r1\r>' }, 'identity_invalid'],
  ];
  for (const [response, expected] of cases) {
    const port = new FakePort(); port.answer(response);
    await assert.rejects(identifyAdapter(port), code(expected)); assert.equal(port.closeCalls, 1);
  }
});

test('ATI remains a bounded compatibility label rather than a trusted model identifier', async () => {
  const port = new FakePort(); port.answer({ ATZ: 'Custom ELM compatibility\r>', ATI: 'Custom ELM compatibility\r>' });
  const result = await identifyAdapter(port);
  assert.equal(result.identity.elmCompatibility, 'Custom ELM compatibility');
  await result.channel.close();
});

test('fragmented notifications are collected until the prompt, with only the leading exact echo removed', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port);
  const reply = channel.command('STDI'); await tick();
  for (const character of 'STDI\r\n\r\nOBDLink CX r1.0.0\r\n>') port.emit(character);
  assert.deepEqual(await reply, { command: 'STDI', lines: ['OBDLink CX r1.0.0'], raw: 'STDI\r\n\r\nOBDLink CX r1.0.0\r\n' });
  await channel.close();
});

test('an acknowledged write cannot complete a command or start the next queued command', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port);
  let firstResolved = false;
  const first = channel.command('ATI').then(value => { firstResolved = true; return value; });
  const second = channel.command('STI'); await tick();
  assert.deepEqual(port.writes.map(text), ['ATI\r']); assert.equal(firstResolved, false);
  port.emit('ELM327 v1.4b\r'); await tick();
  assert.equal(firstResolved, false); assert.equal(port.writes.length, 1);
  port.emit('>'); await first; await tick();
  assert.deepEqual(port.writes.map(text), ['ATI\r', 'STI\r']);
  port.emit('STN2310 v5.6.19\r>'); assert.deepEqual((await second).lines, ['STN2310 v5.6.19']);
  await channel.close();
});

test('a prompt received before the write acknowledgement still waits for the write result', async () => {
  const port = new FakePort(); const acknowledgement = deferred<void>();
  port.onWrite = () => { port.emit('ELM327 v1.4b\r>'); return acknowledgement.promise; };
  const channel = await openAdapterChannel(port); let completed = false;
  const command = channel.command('ATI').then(value => { completed = true; return value; });
  await tick(); assert.equal(completed, false); acknowledgement.resolve();
  assert.deepEqual((await command).lines, ['ELM327 v1.4b']); await channel.close();
});

test('a write failure after a received prompt rejects the operation instead of reporting success', async () => {
  const port = new FakePort(); const acknowledgement = deferred<void>();
  port.onWrite = () => { port.emit('ELM327 v1.4b\r>'); return acknowledgement.promise; };
  const channel = await openAdapterChannel(port);
  const failed = assert.rejects(channel.command('ATI'), code('command_failed'));
  acknowledgement.reject(new Error('Native write detail must remain private')); await failed;
  await channel.close(); assert.equal(port.closeCalls, 1);
});

test('blank commands, CR injection, batches and all unlisted AT/ST/vehicle requests are rejected before writing', async () => {
  const port = new FakePort(); port.answer(); const channel = await openAdapterChannel(port);
  for (const command of ['', '\r', 'ATI\r0100', 'ATI|0100', 'ATZ\n', 'ati', 'ATSH7E0', 'STPX D:04', '0102', '04', '08', '1003', '2701', '2E123400']) {
    await assert.rejects(channel.command(command as AdapterProbeCommand), code('command_failed'));
  }
  assert.equal(port.writes.length, 0);
  await channel.command('ATI'); assert.deepEqual(port.writes.map(text), ['ATI\r']); await channel.close();
});

test('trailing garbage or a second prompt in the same notification poisons both current and queued work', async () => {
  for (const response of ['ELM327 v1.4b\r>STN2310 v5.6.19\r>', 'ELM327 v1.4b\r>>', 'ELM327 v1.4b\r>garbage']) {
    const port = new FakePort(); const channel = await openAdapterChannel(port);
    const first = assert.rejects(channel.command('ATI'), code('invalid_response'));
    const second = assert.rejects(channel.command('STI'), code('invalid_response'));
    await tick(); port.emit(response); await Promise.all([first, second]); await channel.close();
    assert.deepEqual(port.writes.map(text), ['ATI\r']); assert.equal(port.closeCalls, 1);
  }
});

test('unsolicited bytes after a completed reply cannot become the next command response', async () => {
  const port = new FakePort(); port.answer(); const channel = await openAdapterChannel(port);
  await channel.command('ATI'); port.emit('STN2310 v5.6.19\r>');
  await assert.rejects(channel.command('STI'), code('invalid_response'));
  assert.equal(port.writes.length, 1); await channel.close();
});

test('unexpected ASCII controls, non-ASCII input and empty replies fail closed', async () => {
  for (const response of [ascii('\r>'), ascii('ATI\r>'), ascii('ELM\t327\r>'), Uint8Array.of(0xff), Uint8Array.of(0), ascii('?\r>'), ascii('STOPPED\r>')]) {
    const port = new FakePort(); const channel = await openAdapterChannel(port);
    const failed = assert.rejects(channel.command('ATI'), error => error instanceof AdapterError && ['invalid_response', 'command_failed'].includes(error.code));
    await tick(); port.emit(response); await failed; await channel.close(); assert.equal(port.closeCalls, 1);
  }
});

test('response size is bounded across notifications as well as within one notification', async () => {
  for (const fragmented of [false, true]) {
    const port = new FakePort(); const channel = await openAdapterChannel(port);
    const failed = assert.rejects(channel.command('ATI'), code('response_overflow')); await tick();
    if (fragmented) { for (let i = 0; i < 17; i++) port.emit('A'.repeat(1024)); } else port.emit('A'.repeat(16_385));
    await failed; await channel.close(); assert.equal(port.closeCalls, 1);
  }
});

test('timeout closes the channel, rejects its queue and discards late replies without retry', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port);
  const first = assert.rejects(channel.command('ATI', { timeoutMs: 20 }), code('command_timeout'));
  const second = assert.rejects(channel.command('STI'), code('command_timeout'));
  await Promise.all([first, second]); port.emit('ELM327 v1.4b\r>'); await tick();
  await assert.rejects(channel.command('ATI'), code('command_timeout'));
  assert.deepEqual(port.writes.map(text), ['ATI\r']); await channel.close(); assert.equal(port.closeCalls, 1);
});

test('cancelling a write that never acknowledges closes immediately and late completion cannot revive it', async () => {
  const port = new FakePort(); const acknowledgement = deferred<void>(); port.onWrite = () => acknowledgement.promise;
  const channel = await openAdapterChannel(port); const abort = new AbortController();
  const failed = assert.rejects(channel.command('ATI', { signal: abort.signal }), code('cancelled'));
  await tick(); abort.abort(); await failed; assert.equal(port.closeCalls, 1);
  acknowledgement.resolve(); port.emit('ELM327 v1.4b\r>'); await tick();
  await assert.rejects(channel.command('STI'), code('cancelled')); assert.equal(port.writes.length, 1);
  await channel.close();
});

test('cancelling queued work invalidates the connection rather than sending it later', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port); const abort = new AbortController();
  const first = assert.rejects(channel.command('ATI'), code('cancelled'));
  const queued = assert.rejects(channel.command('STI', { signal: abort.signal }), code('cancelled'));
  abort.abort(); await Promise.all([first, queued]); port.emit('ELM327 v1.4b\r>');
  assert.deepEqual(port.writes.map(text), ['ATI\r']); await channel.close();
});

test('disconnect and notification errors settle in-flight commands using stable codes', async () => {
  for (const failure of ['disconnect', 'notification']) {
    const port = new FakePort(); const channel = await openAdapterChannel(port);
    const failed = assert.rejects(channel.command('ATI'), code(failure === 'disconnect' ? 'connection_lost' : 'notification_failed'));
    await tick();
    if (failure === 'disconnect') port.loseConnection(); else port.fail(new Error('private native payload'));
    await failed; port.emit('ELM327 v1.4b\r>'); await channel.close(); assert.equal(port.closeCalls, 1);
  }
});

test('subscription rejection closes the port before any command can run', async () => {
  const port = new FakePort(); port.onSubscribe = () => { throw new Error('Cannot subscribe'); };
  await assert.rejects(openAdapterChannel(port), code('notification_failed'));
  assert.equal(port.writes.length, 0); assert.equal(port.closeCalls, 1); assert.equal(port.unwatchCalls, 1);
});

test('a subscription completion followed by an immediate native error cannot return an open channel', async () => {
  const port = new FakePort(); const pending = deferred<void>();
  port.onSubscribe = () => pending.promise;
  const failed = assert.rejects(openAdapterChannel(port), code('notification_failed'));
  await tick();
  pending.resolve();
  // The native subscription promise settles before the public open promise.
  // Queue an error in that handoff window.
  await Promise.resolve();
  await Promise.resolve();
  port.fail(new Error('late subscription error'));
  await failed; assert.equal(port.closeCalls, 1);
});

test('subscription timeout closes promptly and cleans up a subscription that arrives late', async () => {
  const port = new FakePort(); const pending = deferred<void>(); port.onSubscribe = () => pending.promise;
  await assert.rejects(openAdapterChannel(port, { subscriptionTimeoutMs: 20 }), code('connect_timeout'));
  assert.equal(port.closeCalls, 1); assert.equal(port.writes.length, 0);
  pending.resolve(); await tick(); assert.equal(port.unsubscribeCalls, 1);
});

test('an abort during subscription cannot leave a late active listener', async () => {
  const port = new FakePort(); const pending = deferred<void>(); const abort = new AbortController();
  port.onSubscribe = () => pending.promise;
  const failed = assert.rejects(openAdapterChannel(port, { signal: abort.signal }), code('cancelled'));
  await tick(); abort.abort(); await failed; assert.equal(port.closeCalls, 1);
  pending.resolve(); await tick(); assert.equal(port.unsubscribeCalls, 1);
});

test('an already aborted identification request performs no UART writes and closes its port', async () => {
  const port = new FakePort(); port.answer(); const abort = new AbortController(); abort.abort();
  await assert.rejects(identifyAdapter(port, abort.signal), code('cancelled'));
  assert.equal(port.writes.length, 0); assert.equal(port.closeCalls, 1);
});

test('manual close is idempotent, rejects pending work and removes all registered observers', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port);
  const failed = assert.rejects(channel.command('ATI'), code('cancelled'));
  await Promise.all([channel.close(), channel.close()]); await failed;
  assert.equal(port.closeCalls, 1); assert.equal(port.unsubscribeCalls, 1); assert.equal(port.unwatchCalls, 1);
  await assert.rejects(channel.command('STI'), code('cancelled'));
});

test('a synchronous native disconnect callback cannot reenter cleanup and close twice', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port); let reentrant: Promise<void> | null = null;
  port.onClose = () => { if (port.closeCalls === 1) reentrant = channel.close(); };
  await channel.close(); await reentrant;
  assert.equal(port.closeCalls, 1); assert.equal(port.unsubscribeCalls, 1);
});

test('failed notification cleanup still disconnects and exposes a bounded cleanup failure', async () => {
  const port = new FakePort(); port.onUnsubscribe = () => { throw new Error('Private cleanup text'); };
  const channel = await openAdapterChannel(port);
  await assert.rejects(channel.close(), code('cleanup_failed')); assert.equal(port.closeCalls, 1);
  await assert.rejects(channel.close(), code('cleanup_failed')); assert.equal(port.closeCalls, 1);
});

test('stalled cleanup is bounded and cannot prevent closing the actual link', async () => {
  const port = new FakePort(); const cleanup = deferred<void>(); port.onUnsubscribe = () => cleanup.promise;
  const channel = await openAdapterChannel(port, { cleanupTimeoutMs: 20 });
  await assert.rejects(channel.close(), code('cleanup_failed')); assert.equal(port.closeCalls, 1); cleanup.resolve();
});

test('a pending initial banner is discarded and cannot satisfy a later request', async () => {
  const port = new FakePort(); port.onSubscribe = () => { port.emit('ELM327 v1.4b\r>'); };
  const channel = await openAdapterChannel(port); let done = false;
  const pending = channel.command('ATI').then(value => { done = true; return value; }); await tick();
  assert.equal(done, false); port.emit('ELM327 v1.4b\r>'); await pending; await channel.close();
});

test('lifetime cancellation after a successful identification closes the established channel', async () => {
  const port = new FakePort(); port.answer(); const abort = new AbortController();
  const result = await identifyAdapter(port, abort.signal); abort.abort();
  await assert.rejects(result.channel.command('ATI'), code('cancelled')); await result.channel.close(); assert.equal(port.closeCalls, 1);
});

test('a completed per-command abort signal does not cancel an unrelated subsequent command', async () => {
  const port = new FakePort(); port.answer(); const channel = await openAdapterChannel(port); const abort = new AbortController();
  await channel.command('ATI', { signal: abort.signal }); abort.abort();
  await channel.command('STI'); assert.equal(port.closeCalls, 0); await channel.close();
});

test('the pending queue is bounded and rejected excess work is never transmitted', async () => {
  const port = new FakePort(); const channel = await openAdapterChannel(port);
  const pending = Array.from({ length: 8 }, () => assert.rejects(channel.command('ATI'), code('cancelled')));
  await assert.rejects(channel.command('STI'), code('command_failed'));
  assert.deepEqual(port.writes.map(text), ['ATI\r']);
  await channel.close(); await Promise.all(pending);
});

test('identity is not returned if unsolicited bytes invalidate the channel during the final handoff', async () => {
  const port = new FakePort(); let finalReply: (() => void) | null = null;
  port.answer();
  const respond = port.onWrite;
  port.onWrite = bytes => {
    if (text(bytes) === 'STDI\r') { finalReply = () => port.emit('OBDLink CX r1.0.0\r>'); return; }
    return respond(bytes);
  };
  const failed = assert.rejects(identifyAdapter(port), code('invalid_response'));
  await tick(); assert.ok(finalReply);
  (finalReply as () => void)();
  port.emit('unsolicited');
  await failed; assert.equal(port.closeCalls, 1);
});

test('invalid timeout options never reach the native transport', async () => {
  const port = new FakePort(); port.answer(); const channel = await openAdapterChannel(port);
  for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 100_000, 1.5]) {
    await assert.rejects(channel.command('ATI', { timeoutMs }), code('command_failed'));
  }
  assert.equal(port.writes.length, 0); await channel.close();
});

test('handshake OK acknowledgements cannot silently contain extra response lines', async () => {
  const port = new FakePort(); port.answer({ ATE0: 'OK\rELM327 v1.4b\r>' });
  await assert.rejects(identifyAdapter(port), code('invalid_response'));
  assert.deepEqual(port.writes.map(text), ['ATZ\r', 'ATE0\r']); assert.equal(port.closeCalls, 1);
});
