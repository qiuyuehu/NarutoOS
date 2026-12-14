import { parentPort, workerData } from 'worker_threads';
import { convertWeeklyResource } from './weekly-localization-converter';

try {
  // The worker already owns the structured clone. Keep the caller's original
  // available for fallback. Electron 11 can abort on ArrayBuffer transfer.
  const bytes: Uint8Array = workerData.body;
  const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = convertWeeklyResource(workerData.kind, input, workerData.entries);
  parentPort!.postMessage(result);
} catch (error) {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
