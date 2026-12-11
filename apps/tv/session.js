'use strict';
// HLS sessions must remain alive even while the native player has enough buffered data.
let mediaSessionTimer = null,
  mediaSessionBusy = false;
async function releaseMediaSession(p) {
  clearInterval(mediaSessionTimer);
  mediaSessionTimer = null;
  if (!p?.serverPlay?.play_link) return;
  let link = p.serverPlay.play_link;
  p.serverPlay = null;
  try {
    await api('media/p', { req: 'media.quit', playLink: link });
  } catch (e) {
    log('sessionReleaseError', e.message);
  }
}
function watchMediaSession(p) {
  clearInterval(mediaSessionTimer);
  if (!p?.serverPlay?.play_link) return;
  const link = p.serverPlay.play_link;
  async function refresh() {
    if (state.play !== p || p.serverPlay?.play_link !== link || mediaSessionBusy) return;
    mediaSessionBusy = true;
    try {
      const response = await api('media/p', { req: 'media.transcodeStatis', playLink: link });
      if (response?.result === 'fail')
        log('sessionError', { errno: response.errno, message: response.errmsg });
      else
        log('sessionAlive', {
          result: response?.result,
          resolution: response?.resolution,
          bitrate: response?.bitrate,
        });
    } catch (e) {
      log('sessionError', e.message);
    } finally {
      mediaSessionBusy = false;
    }
  }
  refresh();
  mediaSessionTimer = setInterval(refresh, 10000);
}
const loadBeforeSession = loadPlayback;
loadPlayback = async function (resume) {
  const p = state.play;
  await releaseMediaSession(p);
  try {
    await loadBeforeSession(resume);
    if (state.play === p) watchMediaSession(p);
  } catch (e) {
    await releaseMediaSession(p);
    throw e;
  }
};
const stopBeforeSession = stop;
stop = async function () {
  const p = state.play;
  try {
    await stopBeforeSession();
  } finally {
    await releaseMediaSession(p);
  }
};
// The player function resolves the current global loadPlayback and saveProgress at call time.
const playBeforeSession = play;
play = async function (guid, start) {
  await releaseMediaSession(state.play);
  return playBeforeSession(guid, start);
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.play) {
    video.pause();
    saveProgress();
  }
});
Object.assign(window.fntv, { play, stop, loadPlayback, releaseMediaSession, watchMediaSession });
$('#stop').onclick = () => stop();
