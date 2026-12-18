'use strict';
let nativeAudioBridge = null;
function needsLocalAudio(p) {
  const audio = p?.streams.audio_streams.find((a) => a.guid === p.audioGuid);
  return ['dts', 'truehd', 'mlp'].includes(indexedAudioCodec(audio?.codec_name));
}
function attachLocalAudio(p, start = p.loaded ? nativeVideo.currentTime : p.start || 0) {
  if (!needsLocalAudio(p)) return;
  nativeAudioBridge?.dispose();
  nativeAudioBridge = new NativeAudioBridge(p, start);
  nativeVideo.muted = true;
  log('localAudioAttached', { codec: selectedStreams(p).a?.codec_name });
  nativeAudioBridge.resume();
}
const cleanupBeforeNativeAudio = cleanupVideo;
cleanupVideo = function () {
  nativeAudioBridge?.dispose();
  nativeAudioBridge = null;
  nativeVideo.muted = false;
  cleanupBeforeNativeAudio();
};
for (const name of ['pause', 'ended'])
  nativeVideo.addEventListener(name, () => nativeAudioBridge?.suspend());
nativeVideo.addEventListener('waiting', () => nativeAudioBridge?.noteWaiting());
nativeVideo.addEventListener('seeking', () => nativeAudioBridge?.seek(video.currentTime));
for (const name of ['playing', 'seeked'])
  nativeVideo.addEventListener(name, () => nativeAudioBridge?.resume());
nativeVideo.addEventListener('ratechange', () => nativeAudioBridge?.restart());
const audioPanelBeforeLocal = audioPanel;
audioPanel = function () {
  const p = state.play;
  if (!p || p.decoder === 'software') return audioPanelBeforeLocal();
  const tracks = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid);
  panel(
    '音轨',
    tracks
      .map(
        (a, i) =>
          '<button class="choice" data-audio-guid="' +
          esc(a.guid) +
          '" role="radio" aria-checked="' +
          (a.guid === p.audioGuid) +
          '">' +
          esc(
            [
              a.title,
              a.language,
              a.codec_name?.toUpperCase(),
              a.channels ? a.channels + ' 声道' : '',
            ]
              .filter(Boolean)
              .join(' · ') || '音轨 ' + (i + 1),
          ) +
          (a.guid === p.audioGuid ? ' ✓' : '') +
          '</button>',
      )
      .join('') || '<p>没有可用音轨</p>',
  );
  dialog.querySelectorAll('[data-audio-guid]').forEach(
    (b) =>
      (b.onclick = () => {
        const guid = b.dataset.audioGuid;
        if (guid === p.audioGuid) {
          closePanel();
          return;
        }
        const audio = tracks.find((a) => a.guid === guid),
          local = /^(dts|truehd)$/i.test(audio.codec_name || ''),
          index = tracks.findIndex((a) => a.guid === guid);
        if (!local && !nativeVideo.audioTracks?.[index]) {
          notify('电视未提供该音轨的切换接口');
          return;
        }
        nativeAudioBridge?.dispose();
        nativeAudioBridge = null;
        p.audioGuid = guid;
        if (local) attachLocalAudio(p);
        else {
          nativeVideo.muted = false;
          Array.from(nativeVideo.audioTracks).forEach((t, i) => (t.enabled = i === index));
        }
        closePanel();
        saveProgress();
      }),
  );
};
$('#audio').onclick = () => audioPanel();
Object.assign(window.fntv, { audioPanel, needsLocalAudio });
