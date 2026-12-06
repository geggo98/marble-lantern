import type { Env as WorkerEnv } from "../../src/rendezvous";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("../../src/index");
    }
    interface Env extends WorkerEnv {}
  }
}
