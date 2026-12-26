// Types of probe.mjs for the tests.
export class Probe {
  constructor(state: unknown);
  fetch(): Promise<Response>;
}
declare const worker: { fetch(request: Request, env: unknown): Promise<Response> };
export default worker;
