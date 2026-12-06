import { makeSignalDO, makeWorker } from "./do.js";
import * as core from "../gen/signal-java.js";
export const SignalDO = makeSignalDO(async () => core);
export default makeWorker();
