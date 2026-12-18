// Recorder Weather Recorder for Windows and Linux: a tray app that records the
// primary display, system audio (Windows) and microphone, and saves a JPEG
// screenshot every 10 seconds next to each recording. The macOS version is the
// native app in this repository's Sources folder.
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  screen,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const H = require('./helpers');

const APP_NAME = 'Recorder Weather Recorder';
const SHORTCUT = 'CommandOrControl+Alt+R';
const SHORTCUT_LABEL = process.platform === 'darwin' ? '⌥⌘R' : 'Ctrl+Alt+R';
const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 15_000;

const selfTestSeconds = H.parseSelfTestSeconds(process.argv);
const isWayland = process.platform === 'linux' &&
  (process.env.XDG_SESSION_TYPE === 'wayland' || Boolean(process.env.WAYLAND_DISPLAY));

let tray = null;
let recorderWindow = null;
let recorderReady = null;
let logFile = null;
let quitting = false;

// idle | starting | recording | stopping | failed
let state = 'idle';
let lastError = '';
let current = null;

const weather = { idle: 'Chandigarh: ⛅ Loading...', recording: 'Karnataka: 🌦️ Loading...', lastFetch: 0, fetching: false };

// ---------------------------------------------------------------- logging

function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  console.log(`[Recorder] ${message}`);
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, line);
  } catch {
    // Logging must never break recording.
  }
}

function recordingsFolder() {
  const override = H.argValue(process.argv, 'output-dir') || process.env.RECORDER_OUTPUT_DIR;
  return override || H.defaultRecordingsFolder(process.platform, process.env, os.homedir(), path.join);
}

// ---------------------------------------------------------------- state

function isBusy() {
  return state === 'starting' || state === 'recording' || state === 'stopping';
}

function setState(next, error = '') {
  state = next;
  lastError = error;
  if (error) log(`Recording error: ${error}`);
  updateTray();
}

// ---------------------------------------------------------------- recording

function waitFor(predicate, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (predicate() || Date.now() - started >= timeoutMs) resolve(predicate());
      else setTimeout(check, 100);
    };
    check();
  });
}

async function startRecording() {
  if (isBusy()) return;
  await recorderReady;
  log('Start requested');
  shell.beep();

  const folder = recordingsFolder();
  try {
    await fsp.mkdir(folder, { recursive: true });
    await fsp.access(folder, fs.constants.W_OK);
  } catch (error) {
    setState('failed', `The recordings folder is not writable: ${folder} (${error.message})`);
    return;
  }

  const baseName = H.recordingBaseName();
  current = {
    folder,
    baseName,
    videoPath: null,
    shotsDir: path.join(folder, H.screenshotFolderName(baseName)),
    file: null,
    bytes: 0,
    shotTimer: null,
    shotsStopped: false,
    finished: null,
    resolveFinished: null,
    startTimer: null,
  };
  current.finished = new Promise((resolve) => { current.resolveFinished = resolve; });
  setState('starting');

  const rec = current;
  rec.startTimer = setTimeout(() => {
    if (current === rec && state === 'starting') {
      log('Recording did not start in time');
      abortStart(rec, 'The screen capture did not start within 15 seconds.');
    }
  }, START_TIMEOUT_MS);

  recorderWindow.webContents.send('recorder:start', {
    systemAudio: process.platform === 'win32',
    screenshotsFromVideo: isWayland,
  });
}

async function closeFile(rec) {
  if (!rec.file) return;
  const file = rec.file;
  rec.file = null;
  await new Promise((resolve) => file.end(resolve));
}

async function abortStart(rec, message) {
  clearTimeout(rec.startTimer);
  // In case the page starts capturing after a timeout, make sure it stops.
  if (recorderWindow) recorderWindow.webContents.send('recorder:stop');
  await closeFile(rec);
  if (rec.videoPath) await fsp.rm(rec.videoPath, { force: true });
  if (current === rec) current = null;
  rec.resolveFinished();
  setState('failed', message);
}

async function stopRecording() {
  if (state !== 'recording' || !current) return;
  const rec = current;
  setState('stopping');
  stopScreenshots(rec);
  log('Stop requested');
  recorderWindow.webContents.send('recorder:stop');

  const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), STOP_TIMEOUT_MS));
  if ((await Promise.race([rec.finished, timeout])) === 'timeout') {
    // The page did not report back; close the file so what was written is kept.
    log('Recorder page did not confirm the stop; closing the file anyway');
    await finalize(rec, 'The recorder did not stop cleanly.');
  }
}

async function finalize(rec, reason) {
  if (rec.finalized) return;
  rec.finalized = true;
  clearTimeout(rec.startTimer);
  stopScreenshots(rec);
  await closeFile(rec);
  if (current === rec) current = null;

  let size = 0;
  try {
    size = rec.videoPath ? (await fsp.stat(rec.videoPath)).size : 0;
  } catch {
    size = 0;
  }
  if (size === 0) {
    if (rec.videoPath) await fsp.rm(rec.videoPath, { force: true });
    log('Recording produced no data and was removed');
    setState('failed', reason || 'The recording produced no data.');
  } else {
    log(`Recording saved: ${rec.videoPath} (${size} bytes)`);
    if (reason) setState('failed', `${reason}. The recording so far was saved.`);
    else setState('idle');
    shell.beep();
  }
  rec.resolveFinished();
}

/** Ends a recording in progress and waits until its file is closed. */
async function stopForTermination() {
  for (let i = 0; i < 150; i += 1) {
    if (state === 'recording') await stopRecording();
    else if (state === 'starting' || state === 'stopping') await new Promise((r) => setTimeout(r, 100));
    else return;
  }
  log('Gave up waiting for the recording to finish before quitting');
}

function toggleRecording() {
  if (state === 'recording') stopRecording();
  else if (state === 'idle' || state === 'failed') startRecording();
  else shell.beep();
}

// ---------------------------------------------------------------- screenshots

async function captureScreenshot(rec, elapsedSeconds) {
  const display = screen.getPrimaryDisplay();
  const thumbnailSize = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  const source = sources.find((s) => s.display_id === String(display.id)) || sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('no screen image was returned');
  await writeScreenshot(rec, elapsedSeconds, source.thumbnail.toJPEG(H.profile.jpegQuality));
}

async function writeScreenshot(rec, elapsedSeconds, buffer) {
  await fsp.mkdir(rec.shotsDir, { recursive: true });
  await fsp.writeFile(path.join(rec.shotsDir, H.screenshotFileName(elapsedSeconds)), buffer);
}

function startScreenshots(rec) {
  if (isWayland) return; // The recorder page takes them from the video instead.
  log(`Screenshots every ${H.profile.screenshotIntervalSeconds}s into ${rec.shotsDir}`);
  const startMs = Date.now();
  let index = 0;
  const tick = async () => {
    if (rec.shotsStopped) return;
    const elapsed = index * H.profile.screenshotIntervalSeconds;
    try {
      await captureScreenshot(rec, elapsed);
    } catch (error) {
      log(`Screenshot at ${elapsed}s failed: ${error.message}`);
    }
    index += 1;
    if (rec.shotsStopped) return;
    rec.shotTimer = setTimeout(tick, H.nextScreenshotDelayMs(startMs, index, H.profile.screenshotIntervalSeconds, Date.now()));
  };
  tick();
}

function stopScreenshots(rec) {
  rec.shotsStopped = true;
  clearTimeout(rec.shotTimer);
}

// ---------------------------------------------------------------- recorder page messages

function registerIpc() {
  const fromRecorder = (event) => recorderWindow && event.sender === recorderWindow.webContents;

  ipcMain.handle('recorder:begin', async (event, info) => {
    if (!fromRecorder(event) || !current || state !== 'starting') throw new Error('No recording is starting.');
    const ext = H.extensionForMimeType(info && info.mimeType);
    current.videoPath = path.join(current.folder, `${current.baseName}.${ext}`);
    current.file = fs.createWriteStream(current.videoPath, { flags: 'wx' });
    current.file.on('error', (error) => log(`Writing the recording failed: ${error.message}`));
    log(`Output prepared: ${current.videoPath} (${(info && info.mimeType) || 'default format'})`);
    return current.videoPath;
  });

  ipcMain.handle('recorder:started', (event, info) => {
    if (!fromRecorder(event) || !current || state !== 'starting') return;
    clearTimeout(current.startTimer);
    log(
      `Recording started: ${info.width}x${info.height}, ${info.mimeType}, ` +
      `system audio ${info.systemAudio ? 'on' : 'off'}, microphone ${info.microphone ? 'on' : 'off'}`
    );
    setState('recording');
    current.startedAt = Date.now();
    startScreenshots(current);
  });

  ipcMain.handle('recorder:chunk', (event, buffer) => {
    if (!fromRecorder(event) || !current || !current.file) return;
    const data = Buffer.from(buffer);
    current.bytes += data.length;
    current.file.write(data);
  });

  ipcMain.handle('recorder:screenshot', async (event, elapsedSeconds, buffer) => {
    if (!fromRecorder(event) || !current || state !== 'recording') return;
    await writeScreenshot(current, elapsedSeconds, Buffer.from(buffer));
  });

  ipcMain.handle('recorder:stopped', async (event, info) => {
    if (!fromRecorder(event) || !current) return;
    const reason = info && info.reason;
    if (reason) log(`Capture stopped: ${reason}`);
    await finalize(current, reason);
  });

  ipcMain.handle('recorder:failed', async (event, message) => {
    if (!fromRecorder(event) || !current) return;
    log(`Start failed: ${message}`);
    await abortStart(current, message);
  });

  ipcMain.handle('recorder:log', (event, message) => {
    if (fromRecorder(event)) log(String(message));
  });
}

function createRecorderWindow() {
  recorderWindow = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  recorderReady = recorderWindow.loadFile(path.join(__dirname, 'recorder.html'));
  recorderWindow.webContents.on('render-process-gone', (_e, details) => {
    log(`Recorder page stopped: ${details.reason}`);
    if (current) finalize(current, 'The recorder process stopped');
    createRecorderWindow();
  });
}

function configureMediaAccess() {
  const ses = session.defaultSession;
  const isOwnPage = (url) => typeof url === 'string' && url.startsWith('file://');
  // Microphone ("media") and screen ("display-capture") for our own page only.
  const allowed = new Set(['media', 'display-capture']);

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(allowed.has(permission) && isOwnPage(details.requestingUrl || webContents.getURL()));
  });
  ses.setPermissionCheckHandler((webContents, permission, origin) =>
    allowed.has(permission) && isOwnPage(origin || (webContents && webContents.getURL())));

  // Always the primary display, with system audio where the platform supports it.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const primaryId = String(screen.getPrimaryDisplay().id);
      const source = sources.find((s) => s.display_id === primaryId) || sources[0];
      if (!source) {
        callback({});
        return;
      }
      if (request.audioRequested && process.platform === 'win32') callback({ video: source, audio: 'loopback' });
      else callback({ video: source });
    } catch (error) {
      log(`Choosing the screen failed: ${error.message}`);
      callback({});
    }
  });
}

// ---------------------------------------------------------------- tray

function trayImage(recording) {
  const name = recording ? 'tray-recording.png' : 'tray-idle.png';
  return nativeImage.createFromPath(path.join(__dirname, '..', 'assets', name));
}

function fetchWeather(force = false) {
  if (!force && Date.now() - weather.lastFetch < 300_000) return;
  if (weather.fetching) return;
  weather.fetching = true;

  const fetchOne = async (place) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await net.fetch(`https://wttr.in/${place}?format=%l:+%c+%t`, {
        headers: { 'User-Agent': 'curl/8.0.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) return null;
      const text = (await response.text()).trim().replace(/ {2,}/g, ' ');
      return text || null;
    } catch {
      return null;
    }
  };

  Promise.all([fetchOne('Chandigarh'), fetchOne('Karnataka')]).then(([idle, recording]) => {
    if (idle) weather.idle = idle;
    if (recording) weather.recording = recording;
    weather.lastFetch = Date.now();
    weather.fetching = false;
    updateTray();
  });
}

function buildMenu() {
  const recording = state === 'recording';
  const items = [
    { label: recording ? weather.recording : weather.idle, enabled: false },
    { type: 'separator' },
    {
      label: 'Toggle',
      accelerator: SHORTCUT,
      registerAccelerator: false,
      enabled: !(state === 'starting' || state === 'stopping'),
      click: toggleRecording,
    },
    { label: 'Open Recordings Folder', click: openRecordingsFolder },
  ];
  if (process.platform !== 'linux') {
    items.push({
      label: 'Start at Login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    });
  }
  items.push({ type: 'separator' }, { label: 'Quit', click: () => app.quit() });
  return Menu.buildFromTemplate(items);
}

function tooltip() {
  switch (state) {
    case 'starting': return 'Starting recording…';
    case 'recording': return `Recording — ${SHORTCUT_LABEL} to stop`;
    case 'stopping': return 'Finalizing recording…';
    case 'failed': return `${APP_NAME} — ${lastError}`.slice(0, 120);
    default: return `${APP_NAME} — ${SHORTCUT_LABEL} to start`;
  }
}

function updateTray() {
  if (!tray) return;
  tray.setImage(trayImage(state === 'recording'));
  tray.setToolTip(tooltip());
  tray.setContextMenu(buildMenu());
}

async function openRecordingsFolder() {
  const folder = recordingsFolder();
  await fsp.mkdir(folder, { recursive: true }).catch(() => {});
  const error = await shell.openPath(folder);
  if (error) log(`Could not open the recordings folder: ${error}`);
}

function createTray() {
  tray = new Tray(trayImage(false));
  tray.on('click', () => {
    fetchWeather();
    tray.popUpContextMenu();
  });
  updateTray();
}

// ---------------------------------------------------------------- self-test (CI)

async function runSelfTest() {
  const resultPath = H.argValue(process.argv, 'self-test-result');
  const result = { ok: false, platform: process.platform, arch: process.arch, wayland: isWayland };
  try {
    await startRecording();
    await waitFor(() => state !== 'starting', START_TIMEOUT_MS + 2000);
    if (state !== 'recording') throw new Error(`Recording did not start: ${lastError || state}`);
    const rec = current;
    await new Promise((r) => setTimeout(r, selfTestSeconds * 1000));
    await stopRecording();
    await waitFor(() => !isBusy(), STOP_TIMEOUT_MS);

    const video = rec.videoPath ? await fsp.stat(rec.videoPath).catch(() => null) : null;
    const shots = await fsp.readdir(rec.shotsDir).catch(() => []);
    Object.assign(result, {
      state,
      error: lastError,
      video: rec.videoPath,
      videoBytes: video ? video.size : 0,
      screenshots: shots.sort(),
    });
    result.ok = state === 'idle' && result.videoBytes > 0 && shots.includes('screenshot-00-00-00.jpg');
  } catch (error) {
    result.error = error.message;
  }
  log(`Self-test result: ${JSON.stringify(result)}`);
  if (resultPath) fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
}

// ---------------------------------------------------------------- app lifecycle

if (!selfTestSeconds && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId('com.sachinkumar.InterviewRecorder');

  app.on('window-all-closed', () => {
    // Tray app: keep running without windows.
  });

  app.on('before-quit', (event) => {
    if (quitting || !isBusy()) return;
    event.preventDefault();
    quitting = true;
    stopForTermination().finally(() => app.quit());
  });

  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.whenReady().then(async () => {
    logFile = path.join(app.getPath('logs'), 'recorder.log');
    log(`${APP_NAME} ${app.getVersion()} starting on ${process.platform} ${process.arch}${isWayland ? ' (Wayland)' : ''}`);
    log(`Recordings folder: ${recordingsFolder()}`);

    configureMediaAccess();
    registerIpc();
    createRecorderWindow();

    if (selfTestSeconds) {
      await runSelfTest();
      return;
    }

    createTray();
    fetchWeather(true);
    if (!globalShortcut.register(SHORTCUT, toggleRecording)) {
      log(`The ${SHORTCUT_LABEL} shortcut is used by another app; use the tray menu instead.`);
    }
  });
}
