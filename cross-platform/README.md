# Recorder Weather Recorder for Windows and Linux

The Windows and Linux version of the recorder. It works like the macOS app (in `Sources/`): a tray icon, **Ctrl+Alt+R** to start or stop, screen plus audio recorded in a small MP4, and a JPEG screenshot every 10 seconds in a folder next to the video.

| | Windows 10/11 | Linux (X11 or Wayland) |
| --- | --- | --- |
| Screen | Primary display | Primary display (Wayland asks once per recording which screen to share) |
| System / meeting audio | Yes | Not available |
| Microphone | Yes | Yes |
| Recordings folder | `%LOCALAPPDATA%\screensessions` | `~/.local/share/screensessions` |
| Log | `%APPDATA%\Recorder Weather Recorder\logs\recorder.log` | `~/.config/Recorder Weather Recorder/logs/recorder.log` |

Video is 1280×720 at most, 15 frames per second, about 500 kbps H.264 with AAC audio (WebM where MP4 encoding is not available), so an hour is roughly 250 MB.

If the screen capture ends on its own, the recording made so far is kept. Quitting during a recording waits until the file is saved. If the microphone or system audio is unavailable, the recording continues without it and the log says so.

## Install

From the [Releases page](https://github.com/sachin6174/recorder-meeting/releases):

- **Windows:** `Recorder-Weather-Recorder-<version>-win-x64.exe`. The installer is not code-signed, so Windows SmartScreen may show "Windows protected your PC"; choose **More info → Run anyway**.
- **Linux:** `Recorder-Weather-Recorder-<version>-linux-amd64.deb` (`sudo apt install ./<file>.deb`), or the `.AppImage` (`chmod +x` it, then run it).

The tray menu has **Toggle**, **Open Recordings Folder**, **Start at Login** (Windows) and **Quit**.

## Develop

Needs Node.js 22 or later.

```sh
cd cross-platform
npm ci
npm test                 # unit tests
npm start                # run the tray app
npm run self-test        # record 6 seconds, check the video and screenshot, exit
npm run dist:win         # build the Windows installer (on Windows)
npm run dist:linux       # build the AppImage and .deb (on Linux)
```

The workflow in `.github/workflows/cross-platform.yml` builds both on GitHub's Windows and Ubuntu machines and runs the self-test there. Run it manually with a release tag to attach the installers to that release.

Only record people who have agreed to be recorded.
