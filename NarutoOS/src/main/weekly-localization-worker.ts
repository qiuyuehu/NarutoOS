import { parentPort, workerData } from 'worker_threads';
import { convertWeeklyResource } from './weekly-localization-converter';

try {
  const result = convertWeeklyResource(workerData.kind, Buffer.from(workerData.body), workerData.entries);
  parentPort!.postMessage(result);
} catch (error) {
  parentPort!.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
