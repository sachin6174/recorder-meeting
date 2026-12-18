#!/bin/sh
# Builds and signs dist/Recorder Weather Recorder.app.
#   UNIVERSAL=1  build for Apple silicon and Intel (used by release.sh)
#   RELEASE=1    require the Developer ID identity (needed for notarization)
set -eu

PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_NAME="Recorder Weather Recorder.app"
APP_DIR="$PROJECT_DIR/dist/$APP_NAME"
ENTITLEMENTS="$PROJECT_DIR/AppResources/InterviewRecorder.entitlements"
DEVELOPER_ID="Developer ID Application: Sachin Kumar (M5Q7N9D29M)"
APPLE_DEVELOPMENT="Apple Development: Sachin Kumar (R8H4RTD7R3)"

cd "$PROJECT_DIR"
if test "${UNIVERSAL:-0}" = 1; then
    set -- -c release --arch arm64 --arch x86_64
else
    set -- -c release
fi
/usr/bin/swift build "$@"
BINARY="$(/usr/bin/swift build "$@" --show-bin-path)/InterviewRecorder"

# Start from an empty bundle so files from older builds never ship.
/bin/rm -rf "$APP_DIR"
/bin/mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"
/bin/cp "$BINARY" "$APP_DIR/Contents/MacOS/InterviewRecorder"
/bin/cp "$PROJECT_DIR/AppResources/Info.plist" "$APP_DIR/Contents/Info.plist"

IDENTITIES=$(/usr/bin/security find-identity -v -p codesigning)
if printf '%s' "$IDENTITIES" | /usr/bin/grep -Fq "$DEVELOPER_ID"; then
    SIGNING_IDENTITY="$DEVELOPER_ID"
elif test "${RELEASE:-0}" != 1 && printf '%s' "$IDENTITIES" | /usr/bin/grep -Fq "$APPLE_DEVELOPMENT"; then
    SIGNING_IDENTITY="$APPLE_DEVELOPMENT"
else
    echo "No usable Apple code-signing identity is available." >&2
    echo "Refusing an ad-hoc signature because it would invalidate privacy permissions after each rebuild." >&2
    exit 1
fi

# Hardened runtime and a secure timestamp are required for notarization.
/usr/bin/codesign --force --options runtime --timestamp \
    --entitlements "$ENTITLEMENTS" \
    --identifier com.sachinkumar.InterviewRecorder \
    --sign "$SIGNING_IDENTITY" "$APP_DIR"

echo "$APP_DIR"
