#!/bin/sh
# Builds a universal, Developer ID-signed, notarized and stapled release:
#   release/Recorder-Weather-Recorder-<version>.dmg
#   release/Recorder-Weather-Recorder-<version>.pkg
#
# Notarization uses a notarytool keychain profile (default "recorder-notary"):
#   xcrun notarytool store-credentials recorder-notary \
#       --key AuthKey_XXXX.p8 --key-id XXXX --issuer <issuer-uuid>
set -eu

PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
APP_NAME="Recorder Weather Recorder"
APP_DIR="$PROJECT_DIR/dist/$APP_NAME.app"
INSTALLER_ID="Developer ID Installer: Sachin Kumar (M5Q7N9D29M)"
APP_ID="Developer ID Application: Sachin Kumar (M5Q7N9D29M)"
PROFILE="${NOTARY_PROFILE:-recorder-notary}"
VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$PROJECT_DIR/AppResources/Info.plist")
OUT="$PROJECT_DIR/release"
WORK="$OUT/work"
BASENAME="Recorder-Weather-Recorder-$VERSION"

notarize() {
    echo "Notarizing $(basename "$1")..."
    /usr/bin/xcrun notarytool submit "$1" --keychain-profile "$PROFILE" --wait --timeout 30m |
        /usr/bin/tee "$WORK/notary.log"
    if ! /usr/bin/grep -q "status: Accepted" "$WORK/notary.log"; then
        ID=$(/usr/bin/awk '/^  id:/ { print $2; exit }' "$WORK/notary.log")
        test -n "$ID" && /usr/bin/xcrun notarytool log "$ID" --keychain-profile "$PROFILE" >&2
        echo "Notarization failed for $1" >&2
        exit 1
    fi
}

cd "$PROJECT_DIR"
/bin/rm -rf "$OUT"
/bin/mkdir -p "$WORK"

echo "Running tests..."
/usr/bin/swift test

echo "Building universal app..."
UNIVERSAL=1 RELEASE=1 "$PROJECT_DIR/scripts/build_app.sh"
/usr/bin/codesign --verify --strict --verbose=2 "$APP_DIR"

# 1. Notarize the app itself and staple it, so the copy inside both installers
#    carries its ticket and opens offline.
/usr/bin/ditto -c -k --keepParent "$APP_DIR" "$WORK/app.zip"
notarize "$WORK/app.zip"
/usr/bin/xcrun stapler staple "$APP_DIR"

# 2. DMG with a drag-to-Applications layout.
STAGE="$WORK/dmg"
/bin/mkdir -p "$STAGE"
/usr/bin/ditto "$APP_DIR" "$STAGE/$APP_NAME.app"
/bin/ln -s /Applications "$STAGE/Applications"
/usr/bin/hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$OUT/$BASENAME.dmg"
/usr/bin/codesign --force --timestamp --sign "$APP_ID" "$OUT/$BASENAME.dmg"
notarize "$OUT/$BASENAME.dmg"
/usr/bin/xcrun stapler staple "$OUT/$BASENAME.dmg"

# 3. Signed installer package that installs to /Applications and creates the
#    shared recordings folder.
ROOT="$WORK/pkgroot"
/bin/mkdir -p "$ROOT/Applications"
/usr/bin/ditto "$APP_DIR" "$ROOT/Applications/$APP_NAME.app"
/usr/bin/pkgbuild --analyze --root "$ROOT" "$WORK/components.plist"
# Always install into /Applications, never over a copy found elsewhere on disk.
/usr/libexec/PlistBuddy -c "Set :0:BundleIsRelocatable false" "$WORK/components.plist"
/usr/bin/pkgbuild --root "$ROOT" --component-plist "$WORK/components.plist" \
    --scripts "$PROJECT_DIR/scripts/pkg" \
    --identifier com.sachinkumar.InterviewRecorder.pkg --version "$VERSION" \
    --install-location / "$WORK/component.pkg"
/usr/bin/productbuild --package "$WORK/component.pkg" --sign "$INSTALLER_ID" --timestamp "$OUT/$BASENAME.pkg"
notarize "$OUT/$BASENAME.pkg"
/usr/bin/xcrun stapler staple "$OUT/$BASENAME.pkg"

echo "Verifying..."
/usr/sbin/spctl --assess --type execute --verbose=2 "$APP_DIR"
/usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=2 "$OUT/$BASENAME.dmg"
/usr/sbin/spctl --assess --type install --verbose=2 "$OUT/$BASENAME.pkg"

(cd "$OUT" && /usr/bin/shasum -a 256 "$BASENAME.dmg" "$BASENAME.pkg" > SHA256SUMS.txt)
/bin/rm -rf "$WORK"
echo "Release files:"
ls -lh "$OUT"
