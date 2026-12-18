const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const H = require('../src/helpers');

test('recording names follow the macOS app format', () => {
  const date = new Date(2026, 7, 26, 13, 7, 53);
  assert.equal(H.recordingBaseName(date), 'screensession-2026-08-26_13-07-53');
  assert.equal(H.screenshotFolderName('screensession-2026-08-26_13-07-53'), 'screensession-2026-08-26_13-07-53-screenshots');
});

test('screenshot names follow elapsed time', () => {
  assert.equal(H.screenshotFileName(0), 'screenshot-00-00-00.jpg');
  assert.equal(H.screenshotFileName(90), 'screenshot-00-01-30.jpg');
  assert.equal(H.screenshotFileName(3670), 'screenshot-01-01-10.jpg');
  assert.equal(H.screenshotFileName(-5), 'screenshot-00-00-00.jpg');
});

test('screenshot schedule does not drift after a slow capture', () => {
  assert.equal(H.nextScreenshotDelayMs(1000, 1, 10, 1000), 10_000);
  assert.equal(H.nextScreenshotDelayMs(1000, 1, 10, 4000), 7_000);
  assert.equal(H.nextScreenshotDelayMs(1000, 1, 10, 20_000), 0);
});

test('mime type prefers MP4, then WebM', () => {
  assert.equal(H.chooseMimeType(() => true), 'video/mp4;codecs=avc1,mp4a.40.2');
  assert.equal(H.chooseMimeType((t) => t.startsWith('video/webm')), 'video/webm;codecs=vp9,opus');
  assert.equal(H.chooseMimeType(() => false), '');
  assert.equal(H.extensionForMimeType('video/mp4;codecs=avc1'), 'mp4');
  assert.equal(H.extensionForMimeType('video/webm;codecs=vp9'), 'webm');
  assert.equal(H.extensionForMimeType(''), 'webm');
});

test('recordings folder per platform', () => {
  const j = path.posix.join;
  assert.equal(H.defaultRecordingsFolder('win32', { LOCALAPPDATA: 'C:/Users/a/AppData/Local' }, 'C:/Users/a', j), 'C:/Users/a/AppData/Local/screensessions');
  assert.equal(H.defaultRecordingsFolder('win32', {}, '/h', j), '/h/AppData/Local/screensessions');
  assert.equal(H.defaultRecordingsFolder('linux', {}, '/home/a', j), '/home/a/.local/share/screensessions');
  assert.equal(H.defaultRecordingsFolder('linux', { XDG_DATA_HOME: '/data' }, '/home/a', j), '/data/screensessions');
  assert.equal(H.defaultRecordingsFolder('darwin', {}, '/Users/a', j), '/Users/a/Library/Application Support/screensessions');
});

test('meeting profile stays small: under 300 MB per hour', () => {
  const bytesPerHour = ((H.profile.videoBitRate + H.profile.audioBitRate) * 3600) / 8;
  assert.ok(bytesPerHour / 1e6 < 300);
});

test('command-line parsing', () => {
  assert.equal(H.parseSelfTestSeconds(['app', '--self-test=6']), 6);
  assert.equal(H.parseSelfTestSeconds(['app', '--self-test']), 5);
  assert.equal(H.parseSelfTestSeconds(['app']), 0);
  assert.equal(H.parseSelfTestSeconds(['app', '--self-test=abc']), 0);
  assert.equal(H.argValue(['app', '--output-dir=/tmp/x'], 'output-dir'), '/tmp/x');
  assert.equal(H.argValue(['app'], 'output-dir'), '');
});
