# Table Share

A simple app for two people to connect over **Tailscale** (or a plain IP address): share your screen, chat, and pass files across a shared coffee table. It runs on Windows and Linux and updates itself.

## Install

[Tailscale](https://tailscale.com/download) on both computers is the easiest way to connect (same account, or devices shared both ways). You can also connect by IP address on the same home network, or over the internet with port forwarding.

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
   No Tailscale? Use the **Direct IP** tab and type the other computer's IP address. On the same network use its local IP (192.168.x.x). Over the internet, the other side must forward TCP port 47820 on their router to that computer.
3. That's all. Only **one** of you has to do this, because the other computer learns the address automatically. After that, opening Table Share shows a **Connect to …** button. Click it (either of you) to connect; it doesn't connect on its own at startup unless you turn on *Connect automatically when Table Share opens* in Settings. Once connected, a dropped link reconnects by itself; clicking Disconnect (or switching to another computer) stops both sides from reconnecting until someone clicks Connect.

Optional: in **Settings**, turn on *Start when the computer starts* so the app is always ready.
On Windows, click **Allow** when the app asks about the firewall. This is a one-time step so the other person can reach you.

## Using it

| To... | Do this |
|---|---|
| Chat | Type in the chat box and press **Enter** (Shift+Enter starts a new line) |
| See the coffee table | Click **Table** in the top bar, or minimize the Screen and Chat windows with **–** |
| Send files or folders | Drag them onto the table (or anywhere), or click **Send files…** |
| Move files around | Grab and fling the cards; the other person sees them move live |
| Open a file | Double-click its card. Right-click for Show in folder / Remove from table |
| Different computers | Each computer you connect to has its own table, so it shows only the files shared with that computer. When you connect, both sides sync their copies: missing cards come back and removed ones stay removed |
| Find received files | Click **Received folder** (default: `Downloads/Table Share`) |
| Show your screen | Click **Share my screen** and pick a screen or window |
| See their screen | Click **Ask to see their screen** to send them a request |
| Share both ways | While watching theirs, click **Share my screen too**. You only see their screen; a LIVE tag in the bar shows you are sharing too, with Switch and Stop sharing |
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

How it works: each app listens on TCP port **47820** and dials the saved partner when you click Connect, so whichever side is reachable wins. Chat, file transfer, and screen-share signalling share one WebSocket. The screen video itself is WebRTC, sent directly between Tailscale IPs. Nothing goes through a third-party server.
