import { parentPort, workerData } from "node:worker_threads";
import { createDdddocrRecognizer, ddddocrModelFiles } from "./ddddocr-recognition.ts";
import type {
  DdddocrWorkerData,
  DdddocrWorkerReply,
  DdddocrWorkerRequest,
} from "./ddddocr-worker-recognizer.ts";

/** The worker thread `createDdddocrWorkerRecognizer` starts; it has no other caller. */
const port = parentPort;
if (!port) throw new Error("The ddddocr worker requires a parent port.");

const { modelDirectory }: DdddocrWorkerData = workerData;
const recognizer = createDdddocrRecognizer(ddddocrModelFiles(modelDirectory));

port.on("message", ({ id, image, charset }: DdddocrWorkerRequest) => {
  const bytes = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  recognizer.recognize(bytes, charset).then(
    (recognition): DdddocrWorkerReply => ({ id, ok: true, recognition }),
    (error: unknown): DdddocrWorkerReply => ({
      id,
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }),
  ).then((reply) => port.postMessage(reply));
});
