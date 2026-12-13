# The virus database

The package gets its database when it is built. The workflow downloads these
Sanesecurity sets and puts them in `signatures\` inside the package:

| File | Finds |
| --- | --- |
| `junk.ndb` | spam and phishing text in mail |
| `jurlbl.ndb` | web addresses that spam and phishing mail points at |
| `phish.ndb` | phishing pages and mail |
| `scam.ndb` | scam pages, documents and mail |
| `blurl.ndb` | web addresses used by spam |
| `rogue.hdb` | known rogue programs, by SHA-256 hash |
| `spamimg.hdb` | known spam images, by SHA-256 hash |
| `spamattach.hdb` | known spam attachments, by SHA-256 hash |
| `malwarehash.hsb` | known malware, by SHA-256 hash, any size |
| `hackingteam.hsb` | Hacking Team tools, by SHA-256 hash |
| `foxhole_generic.cdb` | archives whose file names hide a program |
| `foxhole_filename.cdb` | ZIP entries with a dangerous double extension |
| `sanesecurity.ftm` | extra mail file types |
| `sigwhitelist.ign2` | signature names Sanesecurity says to ignore |

They are free to use. If a download fails, the build fails. A package whose
engine cannot start is worse than no package.

## How the mail rules are used

Most of the lines in `junk.ndb`, `jurlbl.ndb`, `phish.ndb`, `scam.ndb` and
`blurl.ndb` have file type `4`, which means mail. The engine loads a type `4`
rule twice: once for mail, and once for the matcher that runs on every file
type. So a saved page, a text file, a document or a file that comes out of an
archive is checked for the same text and web addresses.

The engine still counts each rule once. The app shows the real count.

What this does not do: it does not check a web address that you open in a
browser. The engine reads files, not network traffic.

## Add another file

Put a `.ndb`, `.hdb`, `.hsb`, `.cdb`, `.ftm` or `.ign2` file in this folder. The
build copies those files into `signatures\` next to the downloaded sets. The
name must end in one of the six, or the engine will not load it.

The format of one line in `junk.ndb`:

    Threat.Name:4:*:68657861646563696d616c

That is the threat name, the file type (4 is mail), the offset (`*` is
anywhere), and the bytes to find, written in hexadecimal.
