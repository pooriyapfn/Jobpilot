#!/bin/zsh
# Build a self-contained JobPilot.app: the SwiftUI app + its own Node + the engine and its dependencies.
# The target Mac needs no Node, npm or repo checkout (only Google Chrome for "Fill in Chrome").
# Output: dist/JobPilot.app and dist/JobPilot.zip. Built for this Mac's CPU (arm64 or x86_64).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

NODE_BIN="${JOBPILOT_NODE:-$(command -v node)}"
[[ -x "$NODE_BIN" ]] || { echo "node not found (set JOBPILOT_NODE)"; exit 1; }
"$NODE_BIN" -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<22||(a===22&&b<15)) { console.error("Node 22.15+ required, got "+process.version); process.exit(1) }'

swift build -c release --package-path apps/macos
BIN="$(swift build -c release --package-path apps/macos --show-bin-path)/JobPilot"

APP="$ROOT/dist/JobPilot.app"
RES="$APP/Contents/Resources"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$RES/engine/packages"
cp "$BIN" "$APP/Contents/MacOS/JobPilot"
cp "$NODE_BIN" "$RES/node"

# Engine sources (no tests) and production dependencies. @jobpilot/* stay relative symlinks so node
# resolves them to their real paths (it refuses to run TypeScript from inside node_modules).
cp package.json "$RES/engine/"
for pkg in engine contracts; do
  mkdir -p "$RES/engine/packages/$pkg"
  cp "packages/$pkg/package.json" "$RES/engine/packages/$pkg/"
  cp -R "packages/$pkg/src" "$RES/engine/packages/$pkg/src"
done
rm -rf "$RES/engine/packages/engine/src/tools/job-search/tests"
cp packages/engine/agents.config.ts "$RES/engine/packages/engine/"
mkdir -p "$RES/engine/node_modules/@jobpilot"
ln -s ../../packages/contracts "$RES/engine/node_modules/@jobpilot/contracts"
ln -s ../../packages/engine "$RES/engine/node_modules/@jobpilot/engine"
for d in node_modules/*; do
  name="${d:t}"
  case "$name" in @jobpilot|typescript|@types|.bin|.package-lock.json) continue;; esac
  cp -R "$d" "$RES/engine/node_modules/$name"
done

cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>JobPilot</string>
<key>CFBundleExecutable</key><string>JobPilot</string>
<key>CFBundleIdentifier</key><string>dev.jobpilot.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PL

codesign --force --sign - "$RES/node"
codesign --force --deep --sign - "$APP"
(cd dist && rm -f JobPilot.zip && ditto -c -k --keepParent JobPilot.app JobPilot.zip)
echo "Built $APP ($(du -sh "$APP" | cut -f1)) and dist/JobPilot.zip"
