/**
 * The one error class for every failure that network input causes (spec "Errors"; ADR 0006 "Errors").
 *
 * Origin: ADR 0006, "Errors": uniform failure, no reason to the peer, no fallback.
 * Rationale: a reason code is an oracle. Two instances from different checks must look the same.
 * Limits: the message is constant, there is no `cause`, and no own enumerable property. The name sits on the
 * prototype, because `this.name = ...` would make an own enumerable property.
 */
export class OnlineCryptoError extends Error {
  constructor() {
    super('online crypto failure');
  }
}
Object.defineProperty(OnlineCryptoError.prototype, 'name', { value: 'OnlineCryptoError', enumerable: false, writable: true, configurable: true });

/** Throw the opaque error. Every check on network input ends here. */
export function fail(): never {
  throw new OnlineCryptoError();
}

/** Run a step on network input: any exception, from a noble function or from WebCrypto, becomes OnlineCryptoError. The original is discarded. */
export async function guarded<T>(step: () => Promise<T> | T): Promise<T> {
  try {
    return await step();
  } catch {
    throw new OnlineCryptoError();
  }
}

/** The same for a synchronous step. */
export function guardedSync<T>(step: () => T): T {
  try {
    return step();
  } catch {
    throw new OnlineCryptoError();
  }
}

/** Caller error with a local value of the wrong length (RangeError, never secret bytes in the message). */
export function assertLength(value: Uint8Array, length: number, name: string): void {
  if (!(value instanceof Uint8Array) || value.length !== length) {
    throw new RangeError(`${name} must be ${length} bytes`);
  }
}
