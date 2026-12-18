// Runs in the hidden recorder window. Captures the primary display, system
// audio (Windows) and microphone, encodes with MediaRecorder and streams the
// file to the main process in one-second chunks.
(() => {
  const bridge = window.recorderBridge;
  const H = window.RecorderHelpers;
  const preview = document.getElementById('preview');

  let session = null;

  function stopTracks(stream) {
    if (stream) stream.getTracks().forEach((t) => t.stop());
  }

  async function getDisplay(wantSystemAudio) {
    const video = {
      width: { max: H.profile.width },
      height: { max: H.profile.height },
      frameRate: { max: H.profile.framesPerSecond },
    };
    if (wantSystemAudio) {
      try {
        return await navigator.mediaDevices.getDisplayMedia({ video, audio: true });
      } catch (error) {
        bridge.log(`System audio unavailable, recording without it: ${error.message}`);
      }
    }
    return navigator.mediaDevices.getDisplayMedia({ video, audio: false });
  }

  async function getMicrophone() {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        video: false,
      });
    } catch (error) {
      bridge.log(`Microphone unavailable, recording without it: ${error.message}`);
      return null;
    }
  }

  // MediaRecorder takes one audio track, so system audio and microphone are mixed.
  function mixAudio(streams) {
    const withAudio = streams.filter((s) => s && s.getAudioTracks().length > 0);
    if (withAudio.length === 0) return { tracks: [], context: null };
    const context = new AudioContext({ sampleRate: 48000 });
    const destination = context.createMediaStreamDestination();
    destination.channelCount = 1;
    withAudio.forEach((s) => context.createMediaStreamSource(s).connect(destination));
    return { tracks: destination.stream.getAudioTracks(), context };
  }

  async function grabFrameJpeg() {
    if (!preview.videoWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = preview.videoWidth;
    canvas.height = preview.videoHeight;
    canvas.getContext('2d').drawImage(preview, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', H.profile.jpegQuality / 100));
    return blob ? blob.arrayBuffer() : null;
  }

  // Used where the main process cannot take silent screenshots (Wayland).
  function startFrameScreenshots(s) {
    const startMs = Date.now();
    let index = 0;
    const tick = async () => {
      if (session !== s || s.stopping) return;
      const elapsed = index * H.profile.screenshotIntervalSeconds;
      try {
        const buffer = await grabFrameJpeg();
        if (buffer) await bridge.screenshot(elapsed, buffer);
      } catch (error) {
        bridge.log(`Screenshot at ${elapsed}s failed: ${error.message}`);
      }
      index += 1;
      s.shotTimer = setTimeout(tick, H.nextScreenshotDelayMs(startMs, index, H.profile.screenshotIntervalSeconds, Date.now()));
    };
    tick();
  }

  async function start(options) {
    if (session) return;
    const s = { stopping: false, chain: Promise.resolve(), shotTimer: null };
    session = s;
    try {
      const display = await getDisplay(options.systemAudio);
      s.display = display;
      const mic = await getMicrophone();
      s.mic = mic;

      const videoTrack = display.getVideoTracks()[0];
      if (!videoTrack) throw new Error('No screen video track was provided.');
      const mixed = mixAudio([display, mic]);
      s.audioContext = mixed.context;

      preview.srcObject = new MediaStream([videoTrack]);
      await preview.play().catch(() => {});

      const mimeType = H.chooseMimeType((t) => MediaRecorder.isTypeSupported(t));
      const stream = new MediaStream([videoTrack, ...mixed.tracks]);
      const recorder = new MediaRecorder(stream, {
        mimeType: mimeType || undefined,
        videoBitsPerSecond: H.profile.videoBitRate,
        audioBitsPerSecond: H.profile.audioBitRate,
      });
      s.recorder = recorder;

      await bridge.begin({ mimeType: recorder.mimeType || mimeType });

      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        // Chain so chunks reach the file in order even if blob reads finish out of order.
        s.chain = s.chain.then(async () => bridge.chunk(await event.data.arrayBuffer()));
      };
      recorder.onerror = (event) => finish(`Encoder error: ${event.error ? event.error.message : 'unknown'}`);
      recorder.onstop = () => {
        s.chain.then(() => {
          cleanup(s);
          bridge.stopped({ reason: s.reason || '' });
        });
      };
      // Display unplugged, or sharing stopped by the system: keep what was recorded.
      videoTrack.onended = () => finish('Screen capture ended');

      recorder.onstart = () => {
        bridge.started({
          mimeType: recorder.mimeType || mimeType,
          systemAudio: display.getAudioTracks().length > 0,
          microphone: Boolean(mic),
          width: videoTrack.getSettings().width,
          height: videoTrack.getSettings().height,
        });
        if (options.screenshotsFromVideo) startFrameScreenshots(s);
      };
      recorder.start(1000);
    } catch (error) {
      cleanup(s);
      session = null;
      bridge.failed(error && error.message ? error.message : String(error));
    }
  }

  function finish(reason) {
    const s = session;
    if (!s || s.stopping) return;
    s.stopping = true;
    s.reason = reason || '';
    clearTimeout(s.shotTimer);
    if (s.recorder && s.recorder.state !== 'inactive') {
      s.recorder.stop();
    } else {
      cleanup(s);
      bridge.stopped({ reason: s.reason });
    }
  }

  function cleanup(s) {
    clearTimeout(s.shotTimer);
    stopTracks(s.display);
    stopTracks(s.mic);
    if (s.audioContext) s.audioContext.close().catch(() => {});
    preview.srcObject = null;
    if (session === s) session = null;
  }

  bridge.onStart(start);
  bridge.onStop(() => finish(''));
})();
