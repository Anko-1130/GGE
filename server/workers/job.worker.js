import { startWorker } from "./worker-runtime.js";

startWorker().catch(error => {
  console.error("GGE distributed worker failed:", error);
  process.exitCode = 1;
});
