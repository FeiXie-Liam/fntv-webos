'use strict';
importScripts('vendor/soundtouch.js');
let processor = null;
self.onmessage = ({ data }) => {
  const { id, type } = data;
  try {
    if (type === 'init') {
      processor = new SoundTouchLibrary.SoundTouch();
      processor.stretch.setParameters(data.sampleRate, 0, 0, 8);
      processor.pitch = 1;
      processor.rate = 1;
      processor.tempo = data.tempo;
      self.postMessage({ id });
      return;
    }
    if (!processor) throw Error('音频变速器未初始化');
    const input = new Float32Array(data.samples);
    processor.inputBuffer.putSamples(input, 0, input.length / 2);
    processor.process();
    const count = processor.outputBuffer.frameCount,
      output = new Float32Array(count * 2);
    processor.outputBuffer.receiveSamples(output, count);
    self.postMessage({ id, samples: output.buffer }, [output.buffer]);
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
