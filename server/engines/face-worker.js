// Runs the face model away from the main thread. The library's bundle expects a browser, so this worker gives it a
// minimal window; nothing else in the server sees it.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

globalThis.window = globalThis.window || { document: {} };
const require = createRequire(import.meta.url);
const root = path.dirname(require.resolve('@vladmandic/face-api/package.json'));
console.log = () => {}; console.warn = () => {}; console.info = () => {}; // the library prints a banner; errors still reach the server log
const faceapi = await import(path.join(root, 'dist/face-api.esm.js')); const tf = faceapi.tf; await tf.setBackend('cpu'); await tf.ready();
const load = async (net, name) => { const man = JSON.parse(fs.readFileSync(path.join(root, 'model', `${name}-weights_manifest.json`), 'utf8')); const bin = fs.readFileSync(path.join(root, 'model', `${name}.bin`)); await net.loadFromWeightMap(tf.io.decodeWeights(new Uint8Array(bin).buffer, man.flatMap((g) => g.weights))); };
await load(faceapi.nets.tinyFaceDetector, 'tiny_face_detector_model'); await load(faceapi.nets.faceLandmark68TinyNet, 'face_landmark_68_tiny_model'); await load(faceapi.nets.faceRecognitionNet, 'face_recognition_model');
parentPort.postMessage({ ready: true });
parentPort.on('message', async ({ id, raw, width, height }) => {
  let img; try {
    img = tf.tensor3d(new Uint8Array(raw), [height, width, 3], 'int32');
    const all = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.45 })).withFaceLandmarks(true).withFaceDescriptors();
    const best = all.sort((a, b) => b.detection.box.area - a.detection.box.area)[0];
    parentPort.postMessage({ id, faces: all.length, ...(best ? { score: Math.round(best.detection.score * 1000) / 1000, box: { x: Math.round(best.detection.box.x), y: Math.round(best.detection.box.y), w: Math.round(best.detection.box.width), h: Math.round(best.detection.box.height) }, descriptor: Array.from(best.descriptor, (v) => Math.round(v * 1e5) / 1e5) } : {}) });
  } catch (e) { parentPort.postMessage({ id, error: String(e?.message || e) }); } finally { img?.dispose(); }
});
