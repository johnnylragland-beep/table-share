# Table Share

A simple app for two people to connect over **Tailscale**: share your screen, drag and drop files, and chat. It runs on Windows and Linux and updates itself.

## Install

You need [Tailscale](https://tailscale.com/download) running on both computers, either on the same account or with the device shared.

**Windows**: download and run [Table-Share-Setup.exe](https://github.com/johnnylragland-beep/table-share/releases/latest/download/Table-Share-Setup.exe), or paste this into PowerShell:

```powershell
irm https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/install/install.ps1 | iex
```

Windows may show a "Windows protected your PC" warning because the app isn't code-signed. Click **More info → Run anyway**.

**Linux** (Ubuntu, Mint, Debian, Fedora, Arch...): paste this into a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/install/install.sh | bash
```

## First run

1. Open Table Share. The **Connect** window lists the devices on your Tailscale network.
2. Click the other person's computer. Devices that already have Table Share open show a green check.
3. That's all. Only **one** of you has to do this, because the other computer learns the address automatically. From then on, both apps reconnect by themselves whenever both are open.

Optional: in **Settings**, turn on *Start when the computer starts* so the app is always ready.
On Windows, click **Allow** when the app asks about the firewall. This is a one-time step so the other person can reach you.

## Using it

| To... | Do this |
|---|---|
| Chat | Type in the chat box and press **Enter** (Shift+Enter starts a new line) |
| Send files or folders | Drag them anywhere onto the window, or click **Send…** |
| Find received files | Click **Open folder** (default: `Downloads/Table Share`) |
| Show your screen | Click **Share my screen** and pick a screen or window |
| See their screen | Click **Ask to see their screen** to send them a request |
| Full screen viewer | Double-click the shared screen, or click **Full screen** (Esc leaves) |

## Updates

Installed apps check GitHub for new versions every 2 hours. They download updates in the background and install them when the app closes, or right away from the banner.

To publish a new version (maintainer):

```powershell
.\release.ps1
```

This bumps the version and pushes a tag. GitHub Actions then builds the Windows installer and Linux AppImage and publishes them as a release.

## Development

```powershell
npm install
npm start
```

To test two copies on one PC, run `npm run dev:a` and `npm run dev:b`, then connect one to `127.0.0.1:47822`.

How it works: each app listens on TCP port **47820** and also dials the saved partner, so whichever side is reachable wins. Chat, file transfer, and screen-share signalling share one WebSocket. The screen video itself is WebRTC, sent directly between Tailscale IPs. Nothing goes through a third-party server.
