#!/usr/bin/env bash
# Table Share installer for Linux.
# Run:  curl -fsSL https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/install/install.sh | bash
set -e
URL="http://100.70.228.119/johnnylragland-beep/table-share"  # ubserver, over Tailscale
GH="https://github.com/johnnylragland-beep/table-share/releases/latest/download"  # fallback when ubserver can't be reached
# Try ubserver for 5 seconds, then GitHub.
fetch() { curl -fL --connect-timeout 5 --progress-bar "$URL/$1" -o "$2" || { echo "   ubserver not reachable, using GitHub..."; curl -fL --progress-bar "$GH/$1" -o "$2"; }; }
DESKTOP="$HOME/.local/share/applications/table-share.desktop"

# Questions go to the keyboard even when this script is piped from curl.
# With no keyboard (cron, ssh without -t), the default is used; set TABLE_SHARE_DIR / TABLE_SHARE_DESKTOP=y|n to answer in advance.
ask() {
  local a=""
  if { : </dev/tty; } 2>/dev/null; then
    printf '%s [%s] ' "$1" "$2" >/dev/tty
    read -r a </dev/tty || true
  fi
  echo "${a:-$2}"
}
DIR="${TABLE_SHARE_DIR:-$(ask 'Install folder?' "$HOME/.local/share/table-share")}"
DIR="${DIR/#\~/$HOME}"
WANT_DESKTOP="${TABLE_SHARE_DESKTOP:-$(ask 'Put a shortcut on the desktop? (y/n)' y)}"
APP="$DIR/Table-Share.AppImage"
ICON="$DIR/icon.png"

case "$(uname -m)" in
  x86_64|amd64) FILE="Table-Share.AppImage" ;;
  aarch64|arm64) FILE="Table-Share-arm64.AppImage" ;;   # Raspberry Pi 4/5 (64-bit OS)
  *) echo "Sorry, Table Share doesn't support this processor ($(uname -m)) yet. A 64-bit OS is needed on a Raspberry Pi."; exit 1 ;;
esac

echo "==> Downloading Table Share..."
mkdir -p "$DIR" "$(dirname "$DESKTOP")" "$HOME/.local/bin"
fetch "$FILE" "$APP.tmp"
mv "$APP.tmp" "$APP"
chmod +x "$APP"
curl -fsSL --connect-timeout 5 "$URL/icon.png" -o "$ICON" || curl -fsSL "https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/build/icon.png" -o "$ICON" || true

# AppImages need FUSE 2; newer Ubuntu/Debian/Mint ship without it.
# (ldconfig lives in /sbin, which isn't on a normal user's PATH on Debian.)
if ! { ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null; } | grep -q 'libfuse.so.2'; then
  echo "==> Installing libfuse2 (needed to run AppImages, may ask for your password)..."
  if command -v apt-get >/dev/null; then
    sudo apt-get update -qq && (sudo apt-get install -y libfuse2t64 || sudo apt-get install -y libfuse2)
  elif command -v dnf >/dev/null; then sudo dnf install -y fuse-libs
  elif command -v pacman >/dev/null; then sudo pacman -S --noconfirm fuse2
  elif command -v zypper >/dev/null; then sudo zypper install -y libfuse2
  else echo "   Please install FUSE 2 (libfuse2) with your package manager."; fi
fi

# Avatars are emoji; Raspberry Pi OS and some minimal installs have no emoji font.
if command -v fc-list >/dev/null && ! fc-list 2>/dev/null | grep -qi 'emoji'; then
  echo "==> Installing an emoji font (may ask for your password)..."
  if command -v apt-get >/dev/null; then sudo apt-get install -y fonts-noto-color-emoji || true
  elif command -v dnf >/dev/null; then sudo dnf install -y google-noto-emoji-color-fonts || true
  elif command -v pacman >/dev/null; then sudo pacman -S --noconfirm noto-fonts-emoji || true
  fi
fi

# Screen sharing on wlroots Wayland desktops (Raspberry Pi OS labwc/wayfire, sway) goes through this portal.
case "${XDG_CURRENT_DESKTOP:-}${XDG_SESSION_DESKTOP:-}" in
  *labwc*|*wayfire*|*sway*|*wlroots*|*Hyprland*)
    if [ ! -x /usr/libexec/xdg-desktop-portal-wlr ] && [ ! -x /usr/lib/xdg-desktop-portal-wlr ]; then
      echo "==> Installing the screen-sharing helper (may ask for your password)..."
      if command -v apt-get >/dev/null; then sudo apt-get install -y xdg-desktop-portal xdg-desktop-portal-wlr || true
      elif command -v dnf >/dev/null; then sudo dnf install -y xdg-desktop-portal xdg-desktop-portal-wlr || true
      elif command -v pacman >/dev/null; then sudo pacman -S --noconfirm xdg-desktop-portal xdg-desktop-portal-wlr || true
      fi
    fi ;;
esac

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
case "$WANT_DESKTOP" in
  [Yy]*)
    DESK="$(xdg-user-dir DESKTOP 2>/dev/null || true)"; DESK="${DESK:-$HOME/Desktop}"
    mkdir -p "$DESK" && cp "$DESKTOP" "$DESK/Table Share.desktop" && chmod +x "$DESK/Table Share.desktop"
    gio set "$DESK/Table Share.desktop" metadata::trusted true 2>/dev/null || true   # lets GNOME run it without asking
    ;;
esac
command -v update-desktop-database >/dev/null && update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true

echo "==> Done! Table Share is in $DIR and your applications menu$([ "${WANT_DESKTOP#[Yy]}" != "$WANT_DESKTOP" ] && echo ", and on your desktop"). It updates itself."
nohup "$APP" --no-sandbox >/dev/null 2>&1 &
