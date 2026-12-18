'use strict';
// Unmodified libass runs behind a separate clock port; at most one render can be in flight.
const assWorkerVendor = new URL('vendor/libass/', self.location.href).href;
self.Module = { locateFile: (file) => new URL(file, assWorkerVendor).href };
importScripts(assWorkerVendor + 'subtitles-octopus-worker.js');
const assWorkerDispatch = self.onmessage;
self.onmessage = (event) => {
  if (event.data.target !== 'fntv-ass-clock') return assWorkerDispatch(event);
  const port = event.ports[0];
  port.onmessage = (tick) => {
    const message = tick.data;
    try {
      assWorkerDispatch({ data: { target: 'video', isPaused: true, currentTime: message.time } });
      port.postMessage({ sequence: message.sequence });
    } catch (error) {
      port.postMessage({ sequence: message.sequence, error: String(error) });
    }
  };
};
