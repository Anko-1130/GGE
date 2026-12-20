process.env.GGE_WORKER_QUEUES ||= "gpu";
import("./worker-runtime.js").then(({ startWorker }) => startWorker()).catch(error => {
  console.error("GGE GPU worker failed:", error);
  process.exitCode = 1;
});
