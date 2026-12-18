// Pure helpers shared by the main process (require) and the recorder page
// (<script>, as window.RecorderHelpers). Kept free of Electron so they can be
// unit-tested with node --test.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.RecorderHelpers = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  // Same size-first meeting profile as the macOS app.
  const profile = Object.freeze({
    width: 1280,
    height: 720,
    framesPerSecond: 15,
    videoBitRate: 500_000,
    audioBitRate: 64_000,
    screenshotIntervalSeconds: 10,
    jpegQuality: 70,
  });

  // Preferred first. MP4/H.264 plays everywhere; WebM is the fallback.
  const mimeCandidates = Object.freeze([
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ]);

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function chooseMimeType(isTypeSupported) {
    return mimeCandidates.find((type) => isTypeSupported(type)) || '';
  }

  function extensionForMimeType(mimeType) {
    return /^video\/mp4/.test(mimeType) ? 'mp4' : 'webm';
  }

  /** screensession-2026-08-26_13-07-53.<ext>, in local time. */
  function recordingBaseName(date = new Date()) {
    const d = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const t = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
    return `screensession-${d}_${t}`;
  }

  function screenshotFolderName(baseName) {
    return `${baseName}-screenshots`;
  }

  /** screenshot-00-01-30.jpg for one taken 90 seconds in. */
  function screenshotFileName(elapsedSeconds) {
    const whole = Math.max(0, Math.floor(elapsedSeconds || 0));
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    return `screenshot-${pad(h)}-${pad(m)}-${pad(s)}.jpg`;
  }

  /** Delay until the next screenshot, scheduled against the start time so slow captures do not drift. */
  function nextScreenshotDelayMs(startMs, index, intervalSeconds, nowMs) {
    return Math.max(0, startMs + index * intervalSeconds * 1000 - nowMs);
  }

  /**
   * Where recordings are kept when no override is given:
   *   Windows  %LOCALAPPDATA%\screensessions   (local, never roamed)
   *   Linux    $XDG_DATA_HOME/screensessions   (default ~/.local/share)
   *   macOS    ~/Library/Application Support/screensessions
   */
  function defaultRecordingsFolder(platform, env, home, join) {
    if (platform === 'win32') {
      const base = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
      return join(base, 'screensessions');
    }
    if (platform === 'darwin') {
      return join(home, 'Library', 'Application Support', 'screensessions');
    }
    const base = env.XDG_DATA_HOME || join(home, '.local', 'share');
    return join(base, 'screensessions');
  }

  /** --self-test=6 → 6; absent or invalid → 0. */
  function parseSelfTestSeconds(argv) {
    const arg = argv.find((a) => a.startsWith('--self-test'));
    if (!arg) return 0;
    const value = Number(arg.split('=')[1] || 5);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  function argValue(argv, name) {
    const prefix = `--${name}=`;
    const arg = argv.find((a) => a.startsWith(prefix));
    return arg ? arg.slice(prefix.length) : '';
  }

  return {
    profile,
    mimeCandidates,
    chooseMimeType,
    extensionForMimeType,
    recordingBaseName,
    screenshotFolderName,
    screenshotFileName,
    nextScreenshotDelayMs,
    defaultRecordingsFolder,
    parseSelfTestSeconds,
    argValue,
  };
});
