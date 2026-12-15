#!/usr/bin/env bash
# Table Share installer for Linux.
# Run:  curl -fsSL https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/install/install.sh | bash
set -e
REPO="johnnylragland-beep/table-share"
DIR="$HOME/.local/share/table-share"
APP="$DIR/Table-Share.AppImage"
ICON="$DIR/icon.png"
DESKTOP="$HOME/.local/share/applications/table-share.desktop"

echo "==> Downloading Table Share..."
mkdir -p "$DIR" "$(dirname "$DESKTOP")" "$HOME/.local/bin"
curl -fL --progress-bar "https://github.com/$REPO/releases/latest/download/Table-Share.AppImage" -o "$APP.tmp"
mv "$APP.tmp" "$APP"
chmod +x "$APP"
curl -fsSL "https://raw.githubusercontent.com/$REPO/main/build/icon.png" -o "$ICON" || true

# AppImages need FUSE 2; newer Ubuntu/Debian/Mint ship without it.
if ! ldconfig -p 2>/dev/null | grep -q 'libfuse.so.2'; then
  echo "==> Installing libfuse2 (needed to run AppImages, may ask for your password)..."
  if command -v apt-get >/dev/null; then
    sudo apt-get update -qq && (sudo apt-get install -y libfuse2t64 || sudo apt-get install -y libfuse2)
  elif command -v dnf >/dev/null; then sudo dnf install -y fuse-libs
  elif command -v pacman >/dev/null; then sudo pacman -S --noconfirm fuse2
  elif command -v zypper >/dev/null; then sudo zypper install -y libfuse2
  else echo "   Please install FUSE 2 (libfuse2) with your package manager."; fi
fi

cat > "$DESKTOP" <<EOF
[Desktop Entry]
Type=Application
Name=Table Share
Comment=Share screens, files and chat over Tailscale
Exec="$APP" --no-sandbox %U
Icon=$ICON
Terminal=false
Categories=Network;
StartupWMClass=Table Share
EOF
ln -sf "$APP" "$HOME/.local/bin/table-share"
command -v update-desktop-database >/dev/null && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true

echo "==> Done! Find 'Table Share' in your applications menu. It updates itself."
nohup "$APP" --no-sandbox >/dev/null 2>&1 &
