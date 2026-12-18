# Rot

A legless monke gore game for VR (WebXR). You move by pushing the floor with your arms, and you rip other monkes apart.

- Plays in the Meta Quest browser, or on a desktop with mouse and keyboard.
- Online play goes through the free public MQTT relay at `public.cloud.shiftr.io` (secure WebSocket, port 443), so players on different networks can meet.
  - Everyone in the same room code plays together. The default room is `main`.
  - Change the room in the menu's **Online room** box, in the in-game online menu (Tab or the ☰ button), or with `?room=yourname` in the URL.
  - The relay is public: anyone who knows a room code could read that room's game traffic. Nothing personal is sent.
  - `?net=p2p` uses direct PeerJS (WebRTC) links instead, through the free public PeerJS server.
- Proximity voice chat: turn it on in the online menu, with A or X in VR, or V on desktop. Voice goes over direct WebRTC calls through the free public PeerJS server, not the relay, so it can fail between some networks. It does not work on claude.ai, where the microphone is blocked.
- Asset credits are in `assets/CREDITS.txt`.

## 1. Host it (GitHub Pages)

1. On GitHub, open the repo and go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Pick the branch `claude/relaxed-lovelace-yqdj49` and the folder `/ (root)`, then click **Save**.
4. After a minute the game is live at `https://beedrix5.github.io/Tile-By-Tile/`.
   - You can already open this address in the Quest browser and play.

## 2. Build the Quest APK (on a computer)

You need Node.js 18 or newer. Meta's guide is at
https://developers.meta.com/horizon/documentation/web/pwa-packaging/.

```sh
npm i -g @meta-quest/bubblewrap-cli
mkdir ripmonke-apk && cd ripmonke-apk
bubblewrap init --manifest=https://beedrix5.github.io/Tile-By-Tile/manifest.webmanifest --metaquest
bubblewrap build
```

- On first run, Bubblewrap offers to download a JDK and the Android SDK. Say yes.
- It also asks to create a signing key. Remember the passwords.
- The result is `app-release-signed.apk`.

## 3. Put it on the headset

1. Turn on Developer Mode for the headset in the Meta Horizon phone app.
2. Plug the headset into the computer with USB and allow USB debugging inside the headset.
3. Install the APK in one of two ways:
   - With adb: `adb install -r app-release-signed.apk`
   - With SideQuest: drag the APK onto it.
4. In the headset, open **Library → Unknown Sources** and start Rot (it may still show as Rip Monke until you rebuild the APK).

The APK loads the game from the GitHub Pages address. Push a change to the branch and the app updates on its next launch, with no rebuild.
