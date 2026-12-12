# Lined Guard (Windows)

An antivirus for Windows: our app, our engine source, our name.

- `Lined Guard.exe` — the app window: engine status, scan a file or a folder,
  the findings list, quarantine, history and a signature update. It is one
  native program (C++ and Win32), so it needs no runtime, no browser and no
  script engine.
- `app/` — the source of that program.
- `engine-src/` — the engine source, already ours. It started as ClamAV 1.5.5:
  the docs, tests, fuzzing and examples are gone, the programs are renamed, and
  the name on them is ours.

## Build

GitHub Actions builds it. There is no build step on your PC.

- [`.github/workflows/antivirus.yml`](../.github/workflows/antivirus.yml) is one
  job on `windows-latest`: it builds `engine-src` with Visual Studio and vcpkg,
  builds `app` with the same compiler, and packs both into one zip.
- Open the **Actions** tab, pick **Lined Guard (Windows)**, then
  **Run workflow**.
- Download `lined-guard-windows-x64` from **Artifacts** at the bottom of the
  run. That one file holds the app and the engine.
- Push a tag like `av-1.0.0` and the zip is also attached to a release.

## Start it

1. Unzip `lined-guard-windows-x64.zip` somewhere permanent. You get one folder
   named `Lined Guard`: the program at the top and the engine in `engine\`.
2. Double-click `Lined Guard.exe`.

You install nothing else. The program carries its own C runtime and uses only
what Windows itself has.

## The window

- The top line shows the engine: its version, its signature count and the date
  of the database, or that it is not running.
- **Scan results** lists what the engine found: the file, the threat name, its
  size and when it was found.
- **Quarantine** lists the files that were moved away. **Put back** returns a
  file to its old folder; **Delete** removes it for good.
- **History** lists past scans: files, threats, problems and how the scan ended.
- **Show in folder** (or a double-click on a row) opens the file in Explorer.
- **Scan a file...** and **Scan a folder...** start a scan. The scan runs in
  the background, so the window stays usable; **Stop** ends it early.
- **Real-time: on/off** turns the watcher on. While it is on, every new file in
  Downloads, Desktop, Documents and Temp is scanned, and a threat goes to
  quarantine at once. The choice is kept for the next start.

## Give it an engine

The app talks to the engine on `127.0.0.1:3310`, the daemon socket, which is how
the engine works on Windows. With no engine, the app says so and offers to start
one.

Our build is already in the folder:

1. `engine\` holds `guardd.exe`, `guard-scan.exe` and every library they need,
   so the folder runs on a PC with no C runtime installed.
2. Press **Start engine**. The app copies our database from `signatures\` into
   `%LOCALAPPDATA%\LinedGuard\db` and then starts the engine.
3. The app writes `%LOCALAPPDATA%\LinedGuard\guardd.conf` (socket 3310, address
   127.0.0.1, database folder, log file) on every start and runs
   `engine\guardd.exe` with it.

## The virus database

The database is ours. It is the folder `signatures\` in this package:
`linedguard.hdb` holds whole files, matched by MD5, and `linedguard.ndb` holds
byte patterns. Nothing is downloaded and no ClamAV server is used.

**Update signatures** copies `signatures\` into `%LOCALAPPDATA%\LinedGuard\db`
and asks a running engine to read the files again. That is how a newer build
with newer signatures reaches a PC that already has an older copy.

The build also adds two vendor databases, in the same text formats, so that
the app catches junk mail and known bad programs:

| File | From | Finds |
| --- | --- | --- |
| `junk.ndb` | Sanesecurity | Spam and phishing text inside mail files |
| `rogue.hdb` | Sanesecurity | Fake antivirus programs and other known malware |

Our own set is small, and it grows with each build. `signatures\README.md`
shows the line format and how to add one.

## Real-time protection

Press **Real-time: on** to watch the folders where new files land. Every 1.5
seconds the app looks for a file that is new or changed, waits until it stops
growing, scans it through the engine, and moves a threat to quarantine at once.
The **Scan results** list gets a row for each one.

That is how a junk mail attachment, a fake installer or a dropped download is
stopped without a manual scan.

What it does not do:

- It has no kernel driver. A file is removed a moment after it lands, not
  blocked inside the file system. A program that starts itself in that moment
  is not stopped.
- Files larger than 64 MB are skipped in the background.
- Only those four folders are watched.
- It needs the engine: with no engine, the button says so.

## When the engine does not start

The app shows what the engine said, and it keeps the engine's words in
`%LOCALAPPDATA%\LinedGuard`:

| File | Holds |
| --- | --- |
| `guardd.out.log` | what the engine printed while it started |
| `guardd.log` | the engine log, `guardd.conf` sends it here |
| `guardd.conf` | the settings the app writes on every start |

## Folders

| Path | Holds |
| --- | --- |
| `%LOCALAPPDATA%\LinedGuard` | the settings, the findings, the history |
| `%LOCALAPPDATA%\LinedGuard\db` | the virus database |
| `%LOCALAPPDATA%\LinedGuard\quarantine` | the files moved out of their folders |
| `engine\` | the engine programs, next to `Lined Guard.exe` |
| `signatures\` | our database, next to `Lined Guard.exe` |

## What the engine source changed

- deleted: docs, tests, fuzzing, examples, CI files, the Jenkinsfile, the
  upstream logo, the formatting helper, the mail filter, the Linux on-access
  daemon and the sample upload tool;
- renamed the programs and their folders: `guardd`, `guard-scan`, `guard-cli`,
  `guard-update`, `guard-sigtool`, `guard-bc`, `guard-top`, `guard-onacc`;
- replaced the product name and site in the sources and in the sample configs.

The shared library keeps the name `libclamav`, and the C symbols keep their
`cl_` names. Those are the interface that signatures and tools expect, and
other code in the tree includes `clamav.h`.

## Licence

The engine is ClamAV, which is GPL-2.0, and its licence files are kept in
`engine-src/` (`COPYING`, `COPYING.txt`). The app is our own code and talks to
the engine over a socket. If you give the built engine to anyone else, you must
keep its licence and source available.
