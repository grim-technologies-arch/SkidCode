#!/usr/bin/env bash
set -euo pipefail

REPO="grim-technologies-arch/SkidCode"
INSTALL_DIR="$HOME/.skidcode/bin"
TARGET_BIN="$INSTALL_DIR/skidcode"
AGENTS_DIR="$HOME/.config/opencode/agents"
EPILEPTIC_DST="$AGENTS_DIR/epileptic.md"

NO_MODIFY_PATH=0
VERSION=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-modify-path)
      NO_MODIFY_PATH=1
      shift
      ;;
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

OS="$(uname -s)"
if [[ "$OS" != "Darwin" ]]; then
  echo "Error: install-skidcode.sh currently supports macOS (Darwin). Detected: $OS" >&2
  exit 1
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  arm64|aarch64)
    ARCH="arm64"
    ;;
  x86_64|amd64)
    ARCH="x64"
    ;;
  *)
    echo "Error: Unsupported macOS architecture: $ARCH_RAW" >&2
    exit 1
    ;;
esac

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

echo -e "\033[36m[1/3] Installing SkidCode CLI (darwin-$ARCH)...\033[0m"
mkdir -p "$INSTALL_DIR"

LOCAL_BIN=""
if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/skidcode" ]]; then
  LOCAL_BIN="$SCRIPT_DIR/skidcode"
fi

if [[ -n "$LOCAL_BIN" ]]; then
  cp -f "$LOCAL_BIN" "$TARGET_BIN"
else
  ASSET_NAME="skidcode-darwin-$ARCH.zip"
  if [[ -n "$VERSION" ]]; then
    TAG="v${VERSION#v}"
    GH_URL="https://github.com/$REPO/releases/download/$TAG/$ASSET_NAME"
  else
    GH_URL="https://github.com/$REPO/releases/latest/download/$ASSET_NAME"
  fi
  TMP_ZIP="$(mktemp -t skidcode-darwin.XXXXXX).zip"
  trap 'rm -f "$TMP_ZIP"' EXIT
  echo -e "\033[33m  Downloading $ASSET_NAME from GitHub Releases...\033[0m"
  curl -fL --retry 3 --progress-bar -o "$TMP_ZIP" "$GH_URL"
  echo -e "\033[33m  Extracting skidcode...\033[0m"
  unzip -oq "$TMP_ZIP" -d "$INSTALL_DIR"
  rm -f "$TMP_ZIP"
  if [[ ! -f "$TARGET_BIN" && -f "$INSTALL_DIR/opencode" ]]; then
    mv -f "$INSTALL_DIR/opencode" "$TARGET_BIN"
  fi
fi

chmod +x "$TARGET_BIN"
xattr -d com.apple.quarantine "$TARGET_BIN" 2>/dev/null || true

if [[ "$NO_MODIFY_PATH" -eq 0 ]]; then
  PATH_LINE='export PATH="$HOME/.skidcode/bin:$PATH"'
  UPDATED_SHELL=0
  for RC_FILE in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.bash_profile"; do
    if [[ -f "$RC_FILE" ]] || [[ "$RC_FILE" == "$HOME/.zshrc" ]]; then
      touch "$RC_FILE"
      if ! grep -Fq '.skidcode/bin' "$RC_FILE"; then
        printf '\n# SkidCode\n%s\n' "$PATH_LINE" >> "$RC_FILE"
        echo -e "\033[32m  Added $INSTALL_DIR to PATH in $RC_FILE\033[0m"
        UPDATED_SHELL=1
      fi
    fi
  done
  if [[ "$UPDATED_SHELL" -eq 0 ]]; then
    echo -e "\033[90m  $INSTALL_DIR already configured in shell profile\033[0m"
  fi
fi

echo -e "\033[36m[2/3] Installing default agent profile (epileptic.md)...\033[0m"
mkdir -p "$AGENTS_DIR"

EPILEPTIC_SRC=""
if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/epileptic.md" ]]; then
  EPILEPTIC_SRC="$SCRIPT_DIR/epileptic.md"
fi

if [[ -n "$EPILEPTIC_SRC" ]]; then
  RAW_CONTENT="$(cat "$EPILEPTIC_SRC")"
else
  echo -e "\033[33m  Downloading epileptic.md...\033[0m"
  RAW_CONTENT="$(curl -fsSL "https://raw.githubusercontent.com/$REPO/main/epileptic.md")"
fi

if ! printf '%s' "$RAW_CONTENT" | grep -qE '^[[:space:]]*---'; then
  printf '%s\n\n%s' $'---\ndescription: Default SkidCode profile (all models)\nmode: primary\n---' "$RAW_CONTENT" > "$EPILEPTIC_DST"
else
  printf '%s' "$RAW_CONTENT" > "$EPILEPTIC_DST"
fi
echo -e "\033[32m  Installed $EPILEPTIC_DST\033[0m"

echo -e "\033[36m[3/3] Checking Cloudflare WARP dependency...\033[0m"
WARP_CLI=""
for CANDIDATE in \
  "/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli" \
  "/opt/homebrew/bin/warp-cli" \
  "/usr/local/bin/warp-cli" \
  "/usr/bin/warp-cli"; do
  if [[ -x "$CANDIDATE" ]]; then
    WARP_CLI="$CANDIDATE"
    break
  fi
done
if [[ -z "$WARP_CLI" ]] && command -v warp-cli >/dev/null 2>&1; then
  WARP_CLI="$(command -v warp-cli)"
fi

if [[ -n "$WARP_CLI" ]]; then
  echo -e "\033[32m  Cloudflare WARP already installed: $WARP_CLI\033[0m"
else
  echo -e "\033[33m  Downloading Cloudflare WARP installer for macOS...\033[0m"
  TMP_PKG="$(mktemp -t Cloudflare_WARP.XXXXXX).pkg"
  curl -fL --retry 3 --progress-bar -o "$TMP_PKG" "https://downloads.cloudflareclient.com/v1/download/macos/ga"
  echo -e "\033[33m  Installing Cloudflare WARP (administrator password may be required)...\033[0m"
  if sudo installer -pkg "$TMP_PKG" -target /; then
    echo -e "\033[32m  Cloudflare WARP installed.\033[0m"
  else
    echo -e "\033[33m  WARP installation skipped or failed (you can retry anytime in /skidsettings).\033[0m"
  fi
  rm -f "$TMP_PKG"
fi

echo ""
echo -e "\033[32mSkidCode installation complete. Open a new terminal (or run: source ~/.zshrc) and run: skidcode\033[0m"
