# Recorder Weather Recorder

A consent-first menu-bar app for recording interview practice and interviews when every participant has explicitly agreed.

| Platform | Download | Source |
| --- | --- | --- |
| macOS 15+ (Apple silicon and Intel) | `.pkg` or `.dmg`, signed and notarized | Native Swift app, this folder |
| Windows 10/11 (x64) | `-win-x64.exe` installer | [`cross-platform/`](cross-platform/README.md) |
| Linux x64 | `.deb` or `.AppImage` | [`cross-platform/`](cross-platform/README.md) |

All downloads are on the [Releases page](https://github.com/sachin6174/recorder-meeting/releases). The rest of this page describes the macOS app; see [cross-platform/README.md](cross-platform/README.md) for Windows and Linux.

## What it records

- Main display at a maximum canvas of 1280×720 and 15 frames per second
- System/meeting audio
- Default microphone
- Apple VideoToolbox hardware-accelerated HEVC/H.265 in an MP4 container
- A strict 572 kbps total meeting profile (500 kbps video plus speech-optimized audio)
- A projected size of about 22 MB for 5 minutes or 263 MB for 1 hour, rather than about 120 MB for 5 minutes
- Black letterboxing when the display is not 16:9, which avoids stretching the picture

The compression profile is optimized for interviews, calls, shared documents, and mostly static screen content. HEVC playback is supported by current Apple platforms and modern players; very old devices or software may require conversion to H.264, which produces a larger file at equivalent quality.

Recordings are saved in `/Library/Application Support/screensessions` when that folder exists and is writable (the PKG installer creates it for you). Otherwise they go to `~/Library/Application Support/screensessions`.

While recording, a JPEG screenshot is also saved every 10 seconds (starting at 0:00) into a folder next to the video named after it, for example `screensession-2026-08-26_13-07-53-screenshots/screenshot-00-00-10.jpg`.

## Install

Download the latest release from the [Releases page](https://github.com/sachin6174/recorder-meeting/releases). Both files are signed with Developer ID and notarized by Apple; macOS 15 or later, Apple silicon or Intel.

- **PKG (recommended):** open `Recorder-Weather-Recorder-<version>.pkg` and follow the installer. It installs the app in `/Applications` and creates the shared recordings folder.
- **DMG:** open `Recorder-Weather-Recorder-<version>.dmg` and drag the app to **Applications**. Recordings then go to `~/Library/Application Support/screensessions`.

Then open the app from Applications, look for the cloud icon in the menu bar, and grant the two permissions below the first time you start a recording.

## Controls

- Press **Option–Command–R** anywhere, or choose **Toggle** from the menu-bar menu, to start or stop.
- While recording, the menu-bar icon turns into a red cloud with a bolt.
- The app plays a sound when recording starts and stops.
- If you quit while recording, the app finishes saving the file before it closes.
- If macOS ends the capture on its own (for example a display is unplugged), the recording made so far is kept.

## Build and run

```sh
./scripts/build_app.sh
open "dist/Recorder Weather Recorder.app"
```

## Test, build, and replace the installed application

Run one command from the project folder:

```sh
./scripts/install_app.sh
```

The installation script:

1. Runs all automated tests.
2. Creates and signs the Release application using the stable Apple signing identity.
3. Verifies the built signature.
4. Refuses to continue if an MP4 recording is currently active.
5. Stops an idle installed copy safely.
6. Copies the new build to `/Applications/Recorder Weather Recorder.app`.
7. Verifies the installed signature.
8. Relaunches the app and confirms that its process remains running.

If permission is genuinely missing when you try to start, the app opens its permission guide. macOS requires the user to personally approve:

1. **Screen & System Audio Recording**
2. **Microphone**

The build script uses a stable Apple code-signing identity so rebuilding does not change the app's identity and invalidate an existing permission grant. It deliberately refuses ad-hoc signing. If macOS asks, quit and reopen the app after changing Screen Recording permission. Privacy controls cannot be bypassed or approved programmatically.

## Make a release

```sh
./scripts/release.sh
```

This runs the tests, builds a universal app, signs it with Developer ID and the hardened runtime, notarizes and staples the app, then builds, notarizes and staples `release/Recorder-Weather-Recorder-<version>.dmg` and `.pkg`. It needs the Developer ID Application and Developer ID Installer certificates in the keychain and a notarytool keychain profile named `recorder-notary` (see the top of the script).

## Start at login

Add the app in **System Settings → General → Login Items**. The app has no Dock icon and runs as a menu-bar app.

## Recording responsibility

Tell every participant what will be recorded and obtain explicit agreement before pressing Start. Laws, company policies, and meeting-platform rules vary by location and organization. This app deliberately does not hide its status, disguise itself, suppress macOS privacy indicators, or bypass system permissions.
