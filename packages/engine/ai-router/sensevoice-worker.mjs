import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
try {
  const { OfflineRecognizer } = require('sherpa-onnx-node');
  const recognizer = new OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { senseVoice: { model: workerData.model, language: workerData.language || 'auto', useInverseTextNormalization: 1 },
      tokens: workerData.tokens, numThreads: workerData.numThreads || 2, provider: 'cpu', debug: 0 } });
  for (let index = 0; index < workerData.chunks.length; index++) {
    const chunk = workerData.chunks[index], stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples: chunk.samples });
    recognizer.decode(stream); parentPort.postMessage({ index, startMs: chunk.startMs, durationMs: chunk.samples.length / 16, result: recognizer.getResult(stream) });
  }
  parentPort.postMessage({ done: true });
} catch (error) { parentPort.postMessage({ error: String(error.message).slice(0, 800) }); }
