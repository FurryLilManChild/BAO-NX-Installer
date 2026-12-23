# bao-nx installer

The web installer for bao-nx, Batman: Arkham Origins for the Nintendo Switch. It installs bao-nx 0.5.0 Beta.

**Open the installer:** https://furrylilmanchild.github.io/BAO-NX-Installer/

The page makes the whole Switch package from your own copy of the game, in your browser. Nothing is uploaded: your game
files are read on your computer and the package is saved to your downloads. This repository holds no game data.

## What you need

- Disc 1 of your Xbox 360 copy of Batman: Arkham Origins, as an `.iso` or the folder it was extracted to. (Disc 2 is the
  multiplayer game, which the port does not include.)
- The game's title update 4, as its Xbox 360 package or extracted.
- Optional: the Xbox 360 packages of the DLC you own.
- Chrome or Edge on a computer, with about 12 GB of free disk space.

## Steps

1. Open the installer and choose your game, the title update and your DLC packages. Leave the other options as they are.
2. Start it and leave the page open. The game has about 50,000 shaders and the page makes them all, which takes one to
   several hours depending on the computer. The browser keeps the finished ones: if the page is closed, start it again
   with the same files and it goes on from there.
3. Unzip `bao-nx.zip` onto the root of your Switch's SD card. It makes `switch/bao-nx/` with the game inside.
4. Start `bao-nx.nro` through a Sphaira forwarder (recommended; set its Address Space to 39-bit) or with title takeover (hold R while opening a game). Not
   from the Album.

The `README.md` inside the package covers the port menu, the settings and the known issues.

## About

The installer is a fork of ChanseyIsTheBest's renut_nx_ultimate_installer (through mua2-nx-installer), with Batman: Arkham
Origins' `game.json`, its shader records, a reader for Unreal Engine 3's compressed packages (`lib/ue3.js`) and a shader
step that can be stopped and continued (`lib/build.js`, `lib/journal.js`). `INSTALLER_BASE.md` is the base installer's own
documentation: how the page works and how a port's release is made. Licensed under the GPL-3.0 (`LICENSE`); the licenses
of the parts it uses are in `NOTICES.md`. The port's source is at https://github.com/FurryLilManChild/BAO-NX.

Batman: Arkham Origins is a trademark of its owners (DC Comics and Warner Bros. Entertainment). Not affiliated with or
endorsed by DC Comics, Warner Bros., Microsoft or Nintendo.
