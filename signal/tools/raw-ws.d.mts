// Types of raw-ws.mjs for the tests.
export interface Frame {
  opcode: number;
  payload: Buffer;
}
export function acceptKey(key: string): string;
export function encodeFrame(opcode: number, payload: Buffer | string, mask?: Buffer): Buffer;
export function createDecoder(onFrame: (frame: Frame) => void): (chunk: Buffer) => void;
export interface Connection {
  status: number;
  messages: string[];
  pings: number;
  closeCode: number | null;
  tcpEndedAt: number | null;
  send(text: string): boolean;
  sendBinary(data: Buffer): boolean;
  sendClose(code: number): boolean;
  waitFor<T>(probe: () => T | undefined, ms: number): Promise<T | undefined>;
  destroy(): void;
}
export function connect(url: string, options: { origin: string; timeoutMs?: number }): Promise<Connection>;
