import { AdapterError } from './contracts.ts';
import { isObdCommand, isObdRequest } from '@dakzo/core';
import type { AdapterCommand, AdapterCommandChannel, AdapterIdentity, AdapterIssue, AdapterProbeCommand, AdapterReply, AdapterSerialPort, ReportedAdapterIdentity } from './contracts.ts';

// CX's UART profile supports acknowledged writes. Keeping chunks at the default
// ATT payload size avoids relying on an unqualified negotiated MTU.
const WRITE_BYTES = 20;
const RESPONSE_BYTES = 16_384;
const DIAGNOSTIC_RESPONSE_BYTES = 32_768;
const MAX_PENDING = 8;
const COMMAND_TIMEOUT_MS = 5_000;
const SUBSCRIPTION_TIMEOUT_MS = 15_000;
const CLEANUP_TIMEOUT_MS = 5_000;
const commands = new Set<string>(['ATZ', 'ATE0', 'ATL0', 'ATI', 'STI', 'STDI']);

export type AdapterChannelOptions = {
  signal?: AbortSignal;
  subscriptionTimeoutMs?: number;
  cleanupTimeoutMs?: number;
};

type PendingCommand = {
  command: AdapterCommand;
  resolve: (reply: AdapterReply) => void;
  reject: (error: AdapterError) => void;
  timer: ReturnType<typeof setTimeout>;
  removeAbort: (() => void) | null;
  raw: string;
  receivedBytes: number;
  prompt: boolean;
  finalChunkStarted: boolean;
  acknowledged: boolean;
};

const errorFor = (error: unknown, fallback: AdapterIssue): AdapterError => error instanceof AdapterError ? error : new AdapterError(fallback);
const whitespace = (byte: number): boolean => byte === 0x20 || byte === 0x0d || byte === 0x0a;
const validByte = (byte: number): boolean => byte === 0x0d || byte === 0x0a || (byte >= 0x20 && byte <= 0x7e);

function timeout(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > 60_000) throw new AdapterError('command_failed');
  return value;
}

function invoke(operation: () => Promise<void>): Promise<void> {
  try { return Promise.resolve(operation()); } catch (error) { return Promise.reject(error); }
}

function boundedCleanup(operation: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AdapterError('cleanup_failed')), timeoutMs);
    operation.then(
      () => { clearTimeout(timer); resolve(); },
      () => { clearTimeout(timer); reject(new AdapterError('cleanup_failed')); },
    );
  });
}

function parseReply(command: AdapterCommand, raw: string): AdapterReply {
  const lines = raw.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0]?.toUpperCase() === command) lines.shift();
  if (!lines.length || lines.length > (isObdRequest(command) ? 640 : 64)) throw new AdapterError('invalid_response');
  if (lines.some(line => line === '?' || /^(?:ERROR(?::|$)|STOPPED$|BUFFER FULL$|UART RX OVERFLOW$)/i.test(line))) {
    throw new AdapterError('command_failed');
  }
  if ((command === 'ATE0' || command === 'ATL0' || (isObdCommand(command) && !isObdRequest(command) && command !== 'STPR')) && (lines.length !== 1 || lines[0] !== 'OK')) {
    throw new AdapterError('invalid_response');
  }
  return { command, lines: Object.freeze(lines), raw };
}

/**
 * One UART stream owns one queue. Once a request's outcome becomes ambiguous,
 * this instance is permanently invalidated; only a new BLE connection can
 * establish another channel. No commands are persisted or replayed.
 */
class SerialChannel implements AdapterCommandChannel {
  private readonly port: AdapterSerialPort;
  private readonly cleanupTimeoutMs: number;
  private readonly subscriptionTimeoutMs: number;
  private readonly signal: AbortSignal | undefined;
  private terminal: AdapterError | null = null;
  private opened = false;
  private wrote = false;
  private startupBytes = 0;
  private active: PendingCommand | null = null;
  private pending: PendingCommand[] = [];
  private unsubscribe: (() => Promise<void>) | null = null;
  private unwatchDisconnect: (() => void) | null = null;
  private removeLifetimeAbort: (() => void) | null = null;
  private opening: { resolve: () => void; reject: (error: AdapterError) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private cleanup: Promise<void> | null = null;
  private cleanupFailed = false;

  constructor(port: AdapterSerialPort, options: AdapterChannelOptions) {
    this.port = port;
    this.signal = options.signal;
    this.cleanupTimeoutMs = timeout(options.cleanupTimeoutMs, CLEANUP_TIMEOUT_MS);
    this.subscriptionTimeoutMs = timeout(options.subscriptionTimeoutMs, SUBSCRIPTION_TIMEOUT_MS);
  }

  initialize(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.opening = {
        resolve,
        reject,
        timer: setTimeout(() => this.invalidate(new AdapterError('connect_timeout')), this.subscriptionTimeoutMs),
      };
      if (this.signal?.aborted) { this.invalidate(new AdapterError('cancelled')); return; }
      if (this.signal) {
        const onAbort = () => this.invalidate(new AdapterError('cancelled'));
        this.signal.addEventListener('abort', onAbort, { once: true });
        this.removeLifetimeAbort = () => this.signal?.removeEventListener('abort', onAbort);
      }
      try {
        const unsubscribe = this.port.onDisconnected(() => this.invalidate(new AdapterError('connection_lost')));
        if (this.terminal) { unsubscribe(); return; }
        this.unwatchDisconnect = unsubscribe;
      } catch {
        this.invalidate(new AdapterError('connection_lost'));
        return;
      }

      // Register the callback before allowing any write. A late native
      // subscription result must still be released after cancellation.
      Promise.resolve().then(() => {
        if (this.terminal) throw this.terminal;
        return this.port.subscribe(
          bytes => {
            try { this.receive(bytes); } catch { this.invalidate(new AdapterError('invalid_response')); }
          },
          error => this.invalidate(errorFor(error, 'notification_failed')),
        );
      }).then(
        unsubscribe => {
          if (this.terminal) { this.cleanupLateSubscription(unsubscribe); return; }
          this.unsubscribe = unsubscribe;
          this.opened = true;
          const opening = this.opening;
          this.opening = null;
          if (opening) { clearTimeout(opening.timer); opening.resolve(); }
        },
        error => this.invalidate(errorFor(error, 'notification_failed')),
      );
    });
  }

  assertOpen(): void {
    if (this.terminal) throw this.terminal;
    if (!this.opened) throw new AdapterError('connection_lost');
  }

  command(command: AdapterCommand, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<AdapterReply> {
    if (this.terminal) return Promise.reject(this.terminal);
    if (!this.opened || typeof command !== 'string' || (!commands.has(command) && !isObdCommand(command))) return Promise.reject(new AdapterError('command_failed'));
    let timeoutMs: number;
    try { timeoutMs = timeout(options.timeoutMs, COMMAND_TIMEOUT_MS); } catch (error) { return Promise.reject(error); }
    if (options.signal?.aborted) {
      this.invalidate(new AdapterError('cancelled'));
      return Promise.reject(this.terminal);
    }
    if (this.pending.length + (this.active ? 1 : 0) >= MAX_PENDING) return Promise.reject(new AdapterError('command_failed'));

    return new Promise<AdapterReply>((resolve, reject) => {
      const item: PendingCommand = {
        command, resolve, reject, removeAbort: null, raw: '', receivedBytes: 0,
        prompt: false, finalChunkStarted: false, acknowledged: false,
        // The deadline includes queue time. A stuck predecessor must never
        // leave a requested operation pending indefinitely.
        timer: setTimeout(() => this.invalidate(new AdapterError('command_timeout')), timeoutMs),
      };
      if (options.signal) {
        const onAbort = () => this.invalidate(new AdapterError('cancelled'));
        options.signal.addEventListener('abort', onAbort, { once: true });
        item.removeAbort = () => options.signal?.removeEventListener('abort', onAbort);
      }
      this.pending.push(item);
      this.pump();
    });
  }

  private pump(): void {
    if (this.terminal || this.active || !this.opened) return;
    const item = this.pending.shift();
    if (!item) return;
    this.active = item;
    const bytes = Uint8Array.from([...item.command, '\r'].map(character => character.charCodeAt(0)));
    void this.write(item, bytes);
  }

  private async write(item: PendingCommand, bytes: Uint8Array): Promise<void> {
    try {
      for (let offset = 0; offset < bytes.length; offset += WRITE_BYTES) {
        if (this.terminal || this.active !== item) return;
        const chunk = bytes.slice(offset, offset + WRITE_BYTES);
        item.finalChunkStarted = offset + chunk.length === bytes.length;
        this.wrote = true;
        await this.port.write(chunk);
      }
      if (this.terminal || this.active !== item) return;
      item.acknowledged = true;
      this.finishIfReady(item);
    } catch (error) {
      this.invalidate(errorFor(error, 'command_failed'));
    }
  }

  private receive(bytes: Uint8Array): void {
    if (this.terminal) return;
    const maximum = this.active && isObdRequest(this.active.command) ? DIAGNOSTIC_RESPONSE_BYTES : RESPONSE_BYTES;
    if (!(bytes instanceof Uint8Array) || bytes.length > maximum) {
      this.invalidate(new AdapterError(bytes instanceof Uint8Array ? 'response_overflow' : 'invalid_response'));
      return;
    }
    if (bytes.some(byte => !validByte(byte))) { this.invalidate(new AdapterError('invalid_response')); return; }
    if (!this.wrote) {
      // A startup banner can predate subscription completion. It is never a
      // cached answer for the first command, which performs its own bootstrap.
      this.startupBytes += bytes.length;
      if (this.startupBytes > RESPONSE_BYTES) this.invalidate(new AdapterError('response_overflow'));
      return;
    }
    const item = this.active;
    if (!item) {
      if (bytes.some(byte => !whitespace(byte))) this.invalidate(new AdapterError('invalid_response'));
      return;
    }
    item.receivedBytes += bytes.length;
    if (item.receivedBytes > maximum) { this.invalidate(new AdapterError('response_overflow')); return; }

    for (const byte of bytes) {
      if (item.prompt) {
        // A second response or partial unsolicited line cannot be carried into
        // the next queued command, including within the same notification.
        if (!whitespace(byte)) { this.invalidate(new AdapterError('invalid_response')); return; }
      } else if (byte === 0x3e) {
        if (!item.finalChunkStarted) { this.invalidate(new AdapterError('invalid_response')); return; }
        item.prompt = true;
      } else {
        item.raw += String.fromCharCode(byte);
      }
    }
    this.finishIfReady(item);
  }

  private finishIfReady(item: PendingCommand): void {
    if (this.terminal || this.active !== item || !item.prompt || !item.acknowledged) return;
    let reply: AdapterReply;
    try { reply = parseReply(item.command, item.raw); } catch (error) {
      this.invalidate(errorFor(error, 'invalid_response'));
      return;
    }
    this.active = null;
    this.clear(item);
    item.resolve(reply);
    // Finish parsing the complete native notification before dispatching again.
    void Promise.resolve().then(() => this.pump());
  }

  private clear(item: PendingCommand): void {
    clearTimeout(item.timer);
    item.removeAbort?.();
    item.removeAbort = null;
  }

  private invalidate(error: AdapterError): void {
    if (this.terminal) return;
    this.terminal = error;
    this.opened = false;
    const opening = this.opening;
    this.opening = null;
    if (opening) { clearTimeout(opening.timer); opening.reject(error); }
    const items = this.active ? [this.active, ...this.pending] : this.pending;
    this.active = null;
    this.pending = [];
    for (const item of items) { this.clear(item); item.reject(error); }
    void this.cleanupResources().catch(() => {});
  }

  private cleanupLateSubscription(unsubscribe: () => Promise<void>): void {
    void boundedCleanup(invoke(unsubscribe), this.cleanupTimeoutMs).catch(() => { this.cleanupFailed = true; });
  }

  private cleanupResources(): Promise<void> {
    if (this.cleanup) return this.cleanup;
    // Native close may synchronously notify the controller, which can call
    // channel.close() again. Publish the shared promise before any callbacks.
    let resolveCleanup!: () => void;
    let rejectCleanup!: (error: AdapterError) => void;
    this.cleanup = new Promise<void>((resolve, reject) => { resolveCleanup = resolve; rejectCleanup = reject; });
    for (const remove of [this.unwatchDisconnect, this.removeLifetimeAbort]) {
      try { remove?.(); } catch { this.cleanupFailed = true; }
    }
    this.unwatchDisconnect = null;
    this.removeLifetimeAbort = null;
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    // Disconnect starts even if notification cleanup rejects or never settles.
    const tasks = [invoke(() => this.port.close())];
    if (unsubscribe) tasks.push(invoke(unsubscribe));
    const settled = Promise.allSettled(tasks).then(results => {
      if (this.cleanupFailed || results.some(result => result.status === 'rejected')) throw new AdapterError('cleanup_failed');
    });
    void boundedCleanup(settled, this.cleanupTimeoutMs).then(resolveCleanup, () => {
      this.cleanupFailed = true;
      rejectCleanup(new AdapterError('cleanup_failed'));
    });
    return this.cleanup;
  }

  close(): Promise<void> {
    if (!this.terminal) this.invalidate(new AdapterError('cancelled'));
    return this.cleanupResources().then(() => {
      if (this.cleanupFailed) throw new AdapterError('cleanup_failed');
    });
  }
}

async function createAdapterChannel(port: AdapterSerialPort, options: AdapterChannelOptions): Promise<SerialChannel> {
  let channel: SerialChannel;
  try { channel = new SerialChannel(port, options); } catch (error) {
    await boundedCleanup(invoke(() => port.close()), CLEANUP_TIMEOUT_MS);
    throw errorFor(error, 'connect_failed');
  }
  try {
    await channel.initialize();
    channel.assertOpen();
    return channel;
  } catch (error) {
    await channel.close();
    throw errorFor(error, 'notification_failed');
  }
}

export function openAdapterChannel(port: AdapterSerialPort, options: AdapterChannelOptions = {}): Promise<AdapterCommandChannel> {
  return createAdapterChannel(port, options);
}

function reportedText(value: unknown, maximum = 64): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maximum || !/^[\x20-\x7e]+$/.test(value)) {
    throw new AdapterError('identity_invalid');
  }
  const result = value.trim().replace(/ +/g, ' ');
  if (!result) throw new AdapterError('identity_invalid');
  return result;
}

function version(value: string, parts = 3): string {
  const pattern = parts === 3 ? /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})$/ : /^(\d{1,5})\.(\d{1,5})(?:\.(\d{1,5}))?$/;
  const match = pattern.exec(value);
  if (!match) throw new AdapterError('identity_invalid');
  return match.slice(1).filter(part => part !== undefined).map(part => String(Number(part))).join('.');
}

function reportedIdentity(reported: ReportedAdapterIdentity): { firmware: string | null; bluetoothFirmware: string | null } {
  if (!reported || typeof reported !== 'object') throw new AdapterError('identity_invalid');
  const model = reportedText(reported.model);
  const manufacturer = reportedText(reported.manufacturer);
  if (model.toUpperCase() !== 'OBDLINK CX' || !/^OBD Solutions,? LLC$/i.test(manufacturer)) {
    throw new AdapterError('unsupported_adapter');
  }
  return {
    // Our profile permits an absent DIS firmware value. The mandatory STI reply
    // below remains the authority; a present DIS value must agree.
    firmware: reported.firmware == null ? null : version(reportedText(reported.firmware, 32)),
    bluetoothFirmware: reported.software == null ? null : version(reportedText(reported.software, 32)),
  };
}

function single(reply: AdapterReply, issue: AdapterIssue = 'identity_invalid'): string {
  if (reply.lines.length !== 1 || !reply.lines[0] || reply.lines[0].length > 64) throw new AdapterError(issue);
  return reply.lines[0];
}

/**
 * Checks the reported CX model before any UART byte, then identifies its command
 * interpreter. These checks establish compatibility, not device authenticity.
 * Reference: OBDLink CX Adapter Notes and OBDLink Family FRPM revision F.
 */
export async function identifyAdapter(port: AdapterSerialPort, signal?: AbortSignal): Promise<{ channel: AdapterCommandChannel; identity: AdapterIdentity }> {
  let channel: SerialChannel | null = null;
  let openingAttempted = false;
  try {
    if (signal?.aborted) throw new AdapterError('cancelled');
    const reported = reportedIdentity(port.identity);
    openingAttempted = true;
    channel = await createAdapterChannel(port, { signal });
    single(await channel.command('ATZ', { signal, timeoutMs: 8_000 }), 'invalid_response');
    await channel.command('ATE0', { signal });
    await channel.command('ATL0', { signal });
    const elmCompatibility = single(await channel.command('ATI', { signal }), 'invalid_response');
    const firmwareReply = single(await channel.command('STI', { signal }));
    const firmwareMatch = /^STN(\d{4}) v(\d{1,5}\.\d{1,5}\.\d{1,5})$/i.exec(firmwareReply);
    if (!firmwareMatch) throw new AdapterError('identity_invalid');
    if (firmwareMatch[1] !== '2310') throw new AdapterError('unsupported_adapter');
    const firmware = version(firmwareMatch[2]!);
    if (reported.firmware !== null && reported.firmware !== firmware) throw new AdapterError('identity_invalid');
    const hardwareReply = single(await channel.command('STDI', { signal }));
    const hardwareMatch = /^OBDLink CX r(\d{1,5}\.\d{1,5}(?:\.\d{1,5})?)$/i.exec(hardwareReply);
    if (!hardwareMatch) throw new AdapterError('identity_invalid');
    const hardwareRevision = version(hardwareMatch[1]!, 2);
    if (signal?.aborted) throw new AdapterError('cancelled');
    channel.assertOpen();
    return {
      channel,
      identity: {
        model: 'OBDLink CX', manufacturer: 'OBD Solutions, LLC', firmware,
        bluetoothFirmware: reported.bluetoothFirmware, chip: 'STN2310', hardwareRevision, elmCompatibility,
      },
    };
  } catch (error) {
    if (channel) await channel.close();
    // openAdapterChannel owns cleanup once called, including a failed or
    // cancelled subscription. Do not disconnect its port a second time.
    else if (!openingAttempted) await boundedCleanup(invoke(() => port.close()), CLEANUP_TIMEOUT_MS);
    throw errorFor(error, 'identity_invalid');
  }
}
