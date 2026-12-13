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

## Names

Everything you see carries our name:

- Programs: `Lined Guard.exe`, `guardd.exe`, `guard-cli.exe`, `guard-scan.exe`,
  `guard-sigtool.exe`, `guard-bc.exe`, `guard-top.exe`, `guard-conf.exe`.
- Engine files: `guardcore.dll` (the engine library), `guardunrar.dll` and
  `guardunrar-core.dll` (the RAR reader), `guardmspack.dll` (the CAB and CHM
  reader).
- Every program prints `Lined Guard` as its name, and the Windows file
  properties show `Lined Guard` as the company.
- No message in the package points at the old project's web site.

Two things keep the old names on purpose:

- The C functions inside the engine are still called `cl_...` and `cli_...`.
  They are internal, no user sees them, and a rename would touch every file of
  the engine with no gain for you.
- The source folders are still called `libclamav`, `libclamunrar` and so on.
  Nothing in the package uses those names.

The license stays: the engine started as ClamAV 1.5.5 under the GNU GPL v2, so
`LICENSE` and the copyright lines in the source stay, as the license requires.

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

The window has a dark rail on the left and a light page on the right. All of it
is drawn by the program itself, so it looks the same on every Windows and needs
no picture files.

- The page header has a small pill that says whether the engine is running,
  green or red.
- The big card says **Your PC is protected** when the engine runs, **Scanning
  now** while a scan runs, and **Protection is off** when the engine is down. It
  also shows the engine version, the signature count and the database date.
- Three counters show the files found, the files in quarantine and the time of
  the last scan.
- The buttons in the rail are **Scan results**, **Quarantine** and **History**.
  The chosen page has a blue bar and a brighter name.
- **Real-time guard** is a switch in the rail. While it is on, every new file in
  Downloads, Desktop, Documents and Temp is scanned, and a threat goes to
  quarantine at once. The choice is kept for the next start. The foot of the
  rail counts the files checked and the threats stopped.
- **Scan a file** and **Scan a folder** start a scan. The scan runs in the
  background, so the window stays usable; **Stop scan** ends it early.
- The list shows the file, the threat name, its size, the time and the state.
  **Quarantine** moves a file away, **Put back** returns it to its old folder,
  **Delete** removes it for good, and **Show in folder** (or a double-click on a
  row) opens it in Explorer.
- **Start engine** and **Update database** are under the switch in the rail.
- The line at the bottom of the page tells what the app is doing now.

## Give it an engine

The app talks to the engine on `127.0.0.1:3310`, the daemon socket, which is how
the engine works on Windows. With no engine, the app says so and offers to start
one.

Our build is already in the folder:

1. `engine\` holds `guardd.exe`, `guard-scan.exe` and every library they need,
   so the folder runs on a PC with no C runtime installed.
2. Press **Start engine**. The app copies the database from `signatures\` into
   `%LOCALAPPDATA%\LinedGuard\db` and then starts the engine.
3. The app writes `%LOCALAPPDATA%\LinedGuard\guardd.conf` (socket 3310, address
   127.0.0.1, database folder, log file) on every start and runs
   `engine\guardd.exe` with it.

## The virus database

The repository holds no database. The build downloads fourteen sets from
Sanesecurity and puts them in `signatures\` inside the package:

- spam and phishing text and web addresses: `junk.ndb`, `jurlbl.ndb`,
  `phish.ndb`, `scam.ndb`, `blurl.ndb`
- whole-file hashes: `rogue.hdb`, `spamimg.hdb`, `spamattach.hdb`,
  `malwarehash.hsb`, `hackingteam.hsb`
- archive file names: `foxhole_generic.cdb`, `foxhole_filename.cdb`
- support files: `sanesecurity.ftm` (more mail file types) and
  `sigwhitelist.ign2` (names to ignore)

Most lines of the five spam sets carry the mail file type. The engine loads a
mail rule for mail and for every other file type too, so a saved page, a text
file or a file that comes out of an archive is checked for the same text and
web addresses. The engine still counts each rule once.

One limit stays: the engine reads files, not network traffic. A web address
that you open in a browser is not checked.

All of them are free to use, and they are the only databases the package has.

When the download fails, the build fails. A package whose engine cannot start is
worse than no package.

**Update database** copies `signatures\` into `%LOCALAPPDATA%\LinedGuard\db`,
removes every database file that the package does not hold, and asks a running
engine to read the files again. A new build is how a newer database reaches a PC.

The format of one line, and how to add a file of your own, is in
`signatures\README.md`.

## Real-time protection

Turn **Real-time guard** on to watch the folders where new files land. Every 1.5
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
| `signatures\` | the database the build downloaded |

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
