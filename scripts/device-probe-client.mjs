// Injected only into the separate developer probe package, never the released app.
export const deviceProbeClient = String.raw`
'use strict';
const deviceProbeStartedAt=new Date().toISOString();
const probeMeters=new WeakMap();
function probeAudioMeter(ctx){
  if(!probeMeters.has(ctx)){
    const meter=ctx.createAnalyser(), mute=ctx.createGain();
    meter.fftSize=2048;
    mute.gain.value=0;
    meter.connect(mute);
    mute.connect(ctx.destination);
    probeMeters.set(ctx,meter);
  }
  return probeMeters.get(ctx);
}
(async () => {
  const report = { startedAt: deviceProbeStartedAt, state: 'running', userAgent: navigator.userAgent, checks: [], capabilities: {}, limitations: ['Native file checks prove initialization only; real-time screen output and HDR signaling are unverified.', 'All synthetic audio is muted; speaker, multichannel, passthrough and Atmos output are unverified.'] };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const timeout = (promise, ms = 15000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('probe timeout')), ms);
    promise.then(value => {clearTimeout(timer);resolve(value)}, error => {clearTimeout(timer);reject(error)});
  });
  const save = async () => {
    $('#probeReport').textContent = JSON.stringify(report, null, 2);
    try { await serviceCall('saveProbeReport', { report }); } catch (error) { $('#probeReport').textContent += '\nReport service: '+error.message; }
  };
  const check = async (name, run, limit=30000) => {
    const at = performance.now();
    try { report.checks.push({name,pass:true,details:await timeout(Promise.resolve().then(run),limit),milliseconds:Math.round(performance.now()-at)}); }
    catch(error) { report.checks.push({name,pass:false,error:String(error.message||error),details:error.probeDetails,milliseconds:Math.round(performance.now()-at)}); }
    await save();
  };
  $('#shell').hidden=false;$('#player').hidden=false;$('#main').innerHTML='<h1>FNTV 独立真机验证</h1><p>仅使用合成片源，不连接私人 NAS。验证完成后保留报告。</p><pre id="probeReport" style="font-size:18px;white-space:pre-wrap"></pre>';
  $('#shell').style.zIndex='55';$('#shell').style.background='rgba(0,0,0,.7)';$('#shell').style.pointerEvents='none';
  $('#shell').hidden=true;hideControls();
  autoNext=false;
  report.capabilities = {
    worker:typeof Worker==='function',webAssembly:typeof WebAssembly==='object',videoDecoder:typeof VideoDecoder==='function',
    audioDecoder:typeof AudioDecoder==='function',offscreenCanvas:typeof OffscreenCanvas==='function',
    requestVideoFrameCallback:typeof nativeVideo.requestVideoFrameCallback==='function',
    audioTracks:!!nativeVideo.audioTracks,memory:navigator.deviceMemory||null,
    mediaSource:typeof MediaSource==='function',webgl2:!!document.createElement('canvas').getContext('webgl2'),
  };
  report.capabilities.mime = {};
  for(const mime of ['video/mp4; codecs="avc1.640028"','video/mp4; codecs="hvc1.2.4.L153.B0"','video/mp4; codecs="dvh1.05.06"','audio/mp4; codecs="mp4a.40.2"','audio/mp4; codecs="ac-3"','audio/mp4; codecs="ec-3"','audio/mp4; codecs="dtsc"'])
    report.capabilities.mime[mime]={element:nativeVideo.canPlayType(mime),mse:typeof MediaSource==='function'&&MediaSource.isTypeSupported(mime)};
  const context = new AudioContext();
  report.capabilities.audioDestination={maxChannelCount:context.destination.maxChannelCount,channelCount:context.destination.channelCount,sampleRate:context.sampleRate};
  await context.close();
  await save();
  await check('local-service-node16', async()=>{
    const result=await serviceCall('probeRuntime');
    if(!result.returnValue)throw Error('probe runtime failed');
    return {node:result.node,arch:result.arch};
  });
  state.base='http://127.0.0.1:17878';state.token='synthetic-probe-token';
  await check('relay-configure', async()=>{await configureRelay();return {configured:!!relayConfig.key}});
  await check('chapters-node16',async()=>{
    const response=await fetch(mediaUrl('/local/chapters?media=avc'));
    const data=await response.json();if(!response.ok||data.chapters.length!==3)throw Error(data.error||'Expected 3 chapters');
    return {format:data.format,chapters:data.chapters};
  });
  await check('quicktime-chapters-node16',async()=>{
    const response=await fetch(mediaUrl('/local/chapters?media=qtchapters'));
    const data=await response.json();
    if(!response.ok || data.chapters?.length!==3 || data.chapters[1].start!==2 || data.chapters[1].title!=='正文')throw Error(data.error||'QuickTime text chapter mismatch');
    return {format:data.format,chapters:data.chapters};
  });
  await check('keyframe-worker-real',async()=>{
    const worker=new Worker('preview-worker.js');
    try{
      const result=await timeout(new Promise((resolve,reject)=>{
        worker.onmessage=e=>e.data.error?reject(Error(e.data.error)):resolve(e.data);
        worker.onerror=e=>reject(Error(e.message||'worker failed'));
        worker.postMessage({id:1,time:7,url:mediaUrl('/v/api/v1/media/range/avc')});
      }),10000);
      if(!(result.rgba instanceof ArrayBuffer)||result.rgba.byteLength!==320*180*4||Math.abs(result.time-6)>0.1)throw Error('Wrong keyframe time or dimensions');
      const pixels=new Uint8Array(result.rgba);let colored=0;
      for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]&&Math.max(pixels[i],pixels[i+1],pixels[i+2])-Math.min(pixels[i],pixels[i+1],pixels[i+2])>30)colored++;
      if(colored<100)throw Error('Keyframe pixels are empty or lack synthetic color bars');
      return {time:result.time,bytes:result.bytes,requests:result.requests,coloredPixels:colored};
    }finally{worker.terminate()}
  });
  await check('pgs-png-svg',async()=>{
    const response=await fetch(mediaUrl('/local/subtitle-bitmap?subtitle=synthetic-sup&time=2'));
    const data=await response.json();if(!response.ok)throw Error(data.error||'PGS failed');
    const frames=await prepareBitmapSubtitles(data.bitmapFrames,new AbortController().signal);
    if(!frames.length||!frames[0].images.length)throw Error('Missing PGS images');
    try{
      bitmapSubtitleFrames=frames;video={currentTime:2};renderBitmapSubtitles();
      const svg=bitmapSubtitleLayer,images=svg.querySelectorAll('image');
      if(!images.length||getComputedStyle(svg).display==='none')throw Error('SVG overlay missing');
      const image=new Image();
      const loaded=new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error('SVG rasterization failed'))});
      image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
      await timeout(loaded,5000);
      const canvas=document.createElement('canvas');canvas.width=frames[0].width;canvas.height=frames[0].height;
      const context=canvas.getContext('2d');context.drawImage(image,0,0,canvas.width,canvas.height);
      const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;let painted=0;
      for(let i=3;i<pixels.length;i+=4)if(pixels[i])painted++;
      if(!painted)throw Error('SVG raster stayed empty');
      video.currentTime=4;renderBitmapSubtitles();
      if(getComputedStyle(svg).display!=='none')throw Error('PGS clear event did not hide overlay');
      return {frames:frames.length,x:frames[0].images[0].x,y:frames[0].images[0].y,paintedPixels:painted,cleared:true};
    }finally{clearBitmapSubtitles();video=nativeVideo}
  });
  await check('ass-wasm-chinese',async()=>{
    const p={v:{width:640,height:360},info:{guid:'synthetic'}};
    state.play=p;video={currentTime:2,paused:true};
    const content=deviceProbeAssContent,controller=new AbortController();
    let renderer;
    try{
      const Library=await loadAssLibrary(controller.signal);
      renderer=new AssSubtitleRenderer(p,{guid:'synthetic-ass'},content);
      await renderer.open(Library,[],controller.signal);
      renderer.canvas.style.display='';
      // Worker clock ACK and canvas rendering use different message queues.
      const observe=async visible=>{
        const at=performance.now();
        renderer.render(true);
        while(performance.now()-at<3000){
          await delay(50);
          if(renderer.pending)continue;
          const rgba=renderer.canvas.getContext('2d').getImageData(0,0,renderer.canvas.width,renderer.canvas.height).data;
          let count=0;for(let i=3;i<rgba.length;i+=4)if(rgba[i])count++;
          if(visible?count>=20:count===0)return {count,ms:Math.round(performance.now()-at)};
        }
        throw Error(visible?'ASS canvas stayed empty':'ASS canvas did not clear');
      };
      const paint=await observe(true);
      video.currentTime=8;
      const clear=await observe(false);
      return {paintedPixels:paint.count,remainingPixels:clear.count,paintMs:paint.ms,clearMs:clear.ms};
    }finally{controller.abort();renderer&&renderer.dispose();state.play=null;video=nativeVideo}
  });
  async function nativeFile(id){
    state.play=null;cleanupVideo();video=nativeVideo;nativeVideo.muted=true;$('#player').hidden=false;nativeVideo.style.visibility='visible';hideControls();
    const started=performance.now();
    let frameInfo=null,frameHandle=null;
    if(typeof nativeVideo.requestVideoFrameCallback==='function')frameHandle=nativeVideo.requestVideoFrameCallback((now,metadata)=>{
      frameInfo={firstFrameMs:Math.round(performance.now()-started),mediaTime:metadata.mediaTime,presentedFrames:metadata.presentedFrames};
    });
    try{
      await timeout(new Promise((resolve,reject)=>{
        nativeVideo.onloadeddata=resolve;nativeVideo.onerror=()=>reject(Error('native media error '+(nativeVideo.error&&nativeVideo.error.code)));
        nativeVideo.src=mediaUrl('/v/api/v1/media/range/'+id);nativeVideo.load();nativeVideo.play().catch(reject);
      }),12000);
      const loadedMs=Math.round(performance.now()-started),before=nativeVideo.currentTime;
      await delay(700);
      if(nativeVideo.currentTime<=before)throw Error('Native clock did not advance');
      return {evidence:'initialization-only',screenOutputVerified:false,hdrOutputVerified:false,audibleOutputVerified:false,loadedDataMs:loadedMs,frameInfo,width:nativeVideo.videoWidth,height:nativeVideo.videoHeight,advanced:nativeVideo.currentTime-before,paused:nativeVideo.paused,rate:nativeVideo.playbackRate,visibility:document.visibilityState,display:getComputedStyle(nativeVideo).display,quality:nativeVideo.getVideoPlaybackQuality?{total:nativeVideo.getVideoPlaybackQuality().totalVideoFrames,dropped:nativeVideo.getVideoPlaybackQuality().droppedVideoFrames}:null,audioTracks:nativeVideo.audioTracks?nativeVideo.audioTracks.length:null,muted:true};
    }finally{if(frameHandle!==null)nativeVideo.cancelVideoFrameCallback(frameHandle);nativeVideo.onloadeddata=null;nativeVideo.onerror=null;cleanupVideo()}
  }
  for(const id of ['avc','ac3','eac3','hdr10','hlg'])await check('native-initialization-'+id,()=>nativeFile(id));
  await check('production-mse-aac-initialization-seek',async()=>{
    cleanupVideo();video=nativeVideo;playbackRate=1;
    const p={info:{guid:'synthetic',item:{title:'synthetic',duration:12}},v:{guid:'video',media_guid:'avc',codec_name:'h264',wrapper:'mp4',width:640,height:360,duration:12,bps:800000},
      videoGuid:'video',audioGuid:'audio',subtitleGuid:'_no_display_',start:0,file:{guid:'avc',duration:12},
      streams:{video_streams:[],audio_streams:[{guid:'audio',media_guid:'avc',codec_name:'aac',channels:2}],subtitle_streams:[]}};
    p.streams.video_streams=[p.v];state.play=p;prepareViewing(p);
    const started=performance.now();
    try{
      await timeout(loadPlayback(0),12000);
      await delay(600);
      const before=video.currentTime;
      if(!p.loaded||before<0.1)throw Error('Production playback did not advance');
      const readyMs=Math.round(performance.now()-started),seekAt=performance.now();
      await timeout(video.seekTo(7),10000);await delay(500);
      const seekMs=Math.round(performance.now()-seekAt),position=video.currentTime;
      if(position<6.8||position>10)throw Error('Wrong original seek time '+position);
      return {readyMs,seekMs,position,before,paused:video.paused,nativePosition:nativeVideo.currentTime,audioStats:p.audioStats,decoder:p.decoder,transport:p.transport};
    }finally{cleanupVideo();state.play=null;video=nativeVideo;playbackRate=1}
  });
  for(const [rateId,width,height,fps] of [['hdr-rate',3840,2160,24],['hdr36-rate',3840,2160,36],['hdr1080-rate',1920,1080,24],['hdr36timing-rate',3840,2160,36]])await check('production-mse-'+rateId+'-measurements',async()=>{
    cleanupVideo();video=nativeVideo;playbackRate=1;
    const p={info:{guid:'synthetic-rate',item:{title:'synthetic',duration:36}},v:{guid:'video',media_guid:rateId,codec_name:'hevc',wrapper:'mp4',width,height,duration:36,bps:8000000,color_range_type:'HDR10'},
      videoGuid:'video',audioGuid:'audio',subtitleGuid:'_no_display_',start:0,file:{guid:rateId,duration:36},
      streams:{video_streams:[],audio_streams:[{guid:'audio',media_guid:rateId,codec_name:'aac',channels:2}],subtitle_streams:[]}};
    p.streams.video_streams=[p.v];state.play=p;prepareViewing(p);
    const measurements=[];
    try{
      await timeout(loadPlayback(0),10000);
      for(const rate of [1,1.5]){
        await timeout(requestNativeRate(rate),13000);
        await delay(rate===1?600:4000);
        const at=performance.now(),before=playbackSnapshot().playback,position=video.currentTime;
        await delay(7000);
        const elapsed=(performance.now()-at)/1000,after=playbackSnapshot().playback;
        measurements.push({rate,elapsed,advanced:video.currentTime-position,measuredRate:(video.currentTime-position)/elapsed,totalFrames:after.totalFrames-before.totalFrames,droppedFrames:after.droppedFrames-before.droppedFrames,waits:after.bufferWaits-before.bufferWaits,waitingMs:after.waitingMs-before.waitingMs});
      }
      if(!hardwareRatePlayback){const error=Error('Synthetic HDR throughput fell back from MSE');error.probeDetails={measurements,events:state.events.filter(e=>e.name==='hardwareRateError'||e.name==='hardwareRateBuffer')};throw error}
      return {evidence:'synthetic-low-complexity-throughput',screenOutputVerified:false,hdrOutputVerified:false,audibleOutputVerified:false,width,height,fps,codec:hardwareRatePlayback.config.codec,measurements};
    }finally{cleanupVideo();state.play=null;video=nativeVideo;playbackRate=1}
  });
  for(const direct of [false,true])await check('production-'+(direct?'direct-to-mse':'mse')+'-high-bitrate-pq',async()=>{
    cleanupVideo();video=nativeVideo;playbackRate=1;
    const p={info:{guid:'synthetic-rate',item:{title:'synthetic',duration:60}},v:{guid:'video',media_guid:'stress',codec_name:'hevc',wrapper:'mkv',r_frame_rate:'24/1',width:3840,height:2160,duration:60,bps:stressBitrate,color_range_type:'HDR10'},
      videoGuid:'video',audioGuid:'audio',subtitleGuid:'_no_display_',start:0,file:{guid:'stress',duration:60},
      streams:{video_streams:[],audio_streams:[{guid:'audio',media_guid:'stress',codec_name:'aac',channels:2}],subtitle_streams:[]}};
    p.streams.video_streams=[p.v];state.play=p;prepareViewing(p);
    p.disableHardwareRate=direct;
    const details={evidence:direct?'native-1x-then-mse':'synthetic-mkv-local-relay',screenOutputVerified:false,hdrOutputVerified:false,audibleOutputVerified:false,bps:stressBitrate,measurements:[]};
    try{
      await timeout(loadPlayback(0),10000);
      let engine=hardwareRatePlayback;
      if(direct){
        await timeout((async()=>{while(state.play===p && (!p.loaded||nativeVideo.currentTime<=0)){if(nativeVideo.error)throw Error('Native MKV initialization failed');await delay(100)}})(),10000);
      }else if(!engine)throw Error('High bitrate startup fallback');
      for(const [rate,ms] of [[1,3000],[1.5,8000],[2,12000],[1,2500]]){
        const controlAt=performance.now();
        await timeout(requestNativeRate(rate),13000);
        const controlMs=performance.now()-controlAt;
        await delay(800);
        const nativeOnly=direct && !details.measurements.length;
        if(!nativeOnly && !engine)engine=hardwareRatePlayback;
        const at=performance.now(),before=playbackSnapshot(),position=video.currentTime;
        await delay(ms);
        const elapsed=(performance.now()-at)/1000,after=playbackSnapshot();
        const diff=key=>(after.hardwareStats?.[key]||0)-(before.hardwareStats?.[key]||0);
        const measuredRate=(video.currentTime-position)/elapsed;
        const frames=after.playback.totalFrames-before.playback.totalFrames;
        const dropped=after.playback.droppedFrames-before.playback.droppedFrames;
        const waits=after.playback.bufferWaits-before.playback.bufferWaits;
        const waitingMs=after.playback.waitingMs-before.playback.waitingMs;
        const stable=nativeOnly?video===nativeVideo && p.transport==='direct' && !nativeVideo.error:!!engine && hardwareRatePlayback===engine && engine.rate===rate && !engine.disposed;
        const framesOk=frames>0?dropped/frames<0.01:nativeOnly && frames===0;
        const ok=stable && Math.abs(measuredRate-rate)<rate*0.05 && framesOk && waits===0 && waitingMs===0;
        details.measurements.push({rate,controlMs,elapsed,measuredRate,frames,dropped,waits,waitingMs,stable,ok,transport:p.transport,readBytes:diff('containerBytes'),repeatedBytes:diff('repeatedBytes'),videoBytes:diff('videoBytes'),appendBytes:diff('appendBytes'),appendCalls:diff('appendCalls'),appendMs:diff('appendMs'),quotaRetries:diff('quotaRetries'),chunkKiB:after.hardwareStats?.chunkKiB});
        if(!stable)throw Error('High bitrate playback fallback');
      }
      if(details.measurements.some(value=>!value.ok))throw Error('High bitrate playback missed rate, frame or buffering limits');
      return details;
    }catch(error){
      error.probeDetails=details;throw error;
    }finally{cleanupVideo();state.play=null;video=nativeVideo;playbackRate=1}
  },85000);
  await check('production-mse-pq-dts-rate-seek',async()=>{
    cleanupVideo();video=nativeVideo;playbackRate=1;
    const p={info:{guid:'synthetic-dts',item:{title:'synthetic',duration:60}},
      v:{guid:'video',media_guid:'stress',codec_name:'hevc',wrapper:'mkv',r_frame_rate:'24/1',width:3840,height:2160,duration:60,bps:stressBitrate,color_range_type:'HDR10'},
      videoGuid:'video',audioGuid:'surround',subtitleGuid:'_no_display_',start:0,file:{guid:'stress',duration:60},
      streams:{video_streams:[],audio_streams:[{guid:'audio',media_guid:'stress',codec_name:'aac',channels:2},{guid:'surround',media_guid:'stress',codec_name:'dts',channels:6,sample_rate:48000}],subtitle_streams:[]}};
    p.streams.video_streams=[p.v];state.play=p;prepareViewing(p);
    // Apply the explicit test selection after loading the probe's saved track preference.
    p.audioGuid='surround';
    const details={evidence:'synthetic-pq-dts-pcm-before-mute',audibleOutputVerified:false,hdrOutputVerified:false,measurements:[]};
    try{
      await timeout(loadPlayback(0),10000);
      const engine=hardwareRatePlayback;
      if(!engine)throw Error('DTS startup fallback');
      details.reader=p.audioStats?.reader;
      details.selectedDts=p.audioGuid==='surround';
      if(!details.selectedDts||details.reader!=='shared-dts')throw Error('DTS track not active');
      const wave=new Float32Array(2048);
      const hasSignal=()=>{
        const ctx=engine.bridge?.ctx,meter=probeMeters.get(ctx);
        if(!meter||ctx.state!=='running')return false;
        meter.getFloatTimeDomainData(wave);
        return wave.some(sample=>Math.abs(sample)>0.001);
      };
      for(const [action,rate,seconds] of [
        ['start',1,4],['rate',1.5,8],['rate',2,12],['seek',2,10],
        ['burst',1.5,10],['seek',1.5,10],['rate',2,12],['rate',1,5]
      ]){
        const start=performance.now(),prior=video.currentTime;
        if(action==='seek')await timeout(engine.seekTo(2),13000);
        else if(action==='burst')await timeout(Promise.all([1,2,1.25,1.5].map(rate=>requestNativeRate(rate))),26000);
        else if(action==='rate')await timeout(requestNativeRate(rate),13000);
        const controlMs=performance.now()-start,target=action==='seek'?2:prior;
        if(engine!==hardwareRatePlayback || engine.rate!==rate || Math.abs(video.currentTime-target)>0.8)throw Error('DTS rate or seek target missed');
        while(!hasSignal() && performance.now()-start-controlMs<4000)await delay(50);
        const at=performance.now(),before=playbackSnapshot(),position=video.currentTime;
        const firstSignalMs=hasSignal()?at-start:null;
        let samples=0,active=0,lastSignal=at,maxGapMs=0;
        while(performance.now()-at<seconds*1000){
          await delay(100);
          const now=performance.now();
          samples++;
          maxGapMs=Math.max(maxGapMs,now-lastSignal);
          if(hasSignal()){active++;lastSignal=now}
          if(engine!==hardwareRatePlayback || engine.disposed)throw Error('DTS playback fallback');
        }
        const elapsed=(performance.now()-at)/1000,after=playbackSnapshot();
        const measuredRate=(video.currentTime-position)/elapsed;
        const diff=key=>after.playback[key]-before.playback[key];
        const frames=diff('totalFrames'),dropped=diff('droppedFrames'),waits=diff('bufferWaits'),waitingMs=diff('waitingMs');
        const audio=after.audioStats;
        const scheduled=audio.scheduledSeconds-before.audioStats.scheduledSeconds;
        const batches=(audio.dtsBatches||0)-(before.audioStats.dtsBatches||0);
        const ok=engine.rate===rate && Math.abs(measuredRate-rate)<rate*0.05 && frames>0 && dropped/frames<0.01 &&
          waits===0 && waitingMs===0 && firstSignalMs!==null && active/samples>=0.95 && maxGapMs<500 &&
          Math.abs(scheduled-elapsed)<0.6 && batches>0 && !audio.errors && !audio.recoveries;
        details.measurements.push({action,rate,elapsed,controlMs,firstSignalMs,measuredRate,frames,dropped,waits,waitingMs,scheduled,batches,active,samples,maxGapMs,ok});
      }
      if(details.measurements.some(m=>!m.ok))throw Error('DTS signal, rate, frame or buffering limits missed');
      return details;
    }catch(error){error.probeDetails=details;throw error}
    finally{cleanupVideo();state.play=null;video=nativeVideo;playbackRate=1}
  },180000);
  report.state='complete';report.finishedAt=new Date().toISOString();$('#shell').hidden=false;await save();
})().catch(async error=>{
  const report={startedAt:deviceProbeStartedAt,state:'fatal',error:String(error.message||error)};
  try{await serviceCall('saveProbeReport',{report})}catch(e){}
  const output=document.getElementById('probeReport');if(output)output.textContent=JSON.stringify(report);
});
`;
