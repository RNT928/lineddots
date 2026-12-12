# The Lined Guard virus database

These are our own signatures. The package holds them in `signatures\`, and the
app copies them into `%LOCALAPPDATA%\LinedGuard\db` before it starts the engine.
Nothing is downloaded, and no ClamAV server is used.

The engine reads two kinds of file here:

| File | Holds | A line looks like |
| --- | --- | --- |
| `linedguard.hdb` | whole files, matched by MD5 | `44d88612fea8a8f36de82e1278abb02f:68:Lined-Guard.Test.Eicar` |
| `linedguard.ndb` | byte patterns inside a file | `Lined-Guard.Tool.Mimikatz:0:*:6d696d696b61747a` |

For `linedguard.hdb` the three parts are the MD5 of the file, its size in bytes
(0 means any size), and the threat name.

For `linedguard.ndb` the four parts are the threat name, the target type (0
means any file), the offset (`*` means anywhere in the file, `0` means the first
byte), and the bytes to find, written in hexadecimal.

## Add a signature

1. Write the bytes of the pattern in hexadecimal, for example `malware` is
   `6d616c77617265`.
2. Add one line to `linedguard.ndb`.
3. Put a new build in place and press **Update signatures**.

Keep each pattern long enough to be unlikely in a clean file. A short pattern
finds too much.

## How big it is

This set is small on purpose: it holds the test file and a few known tool
patterns. It is our own database and it grows with each build. It does not
detect as much as a large vendor database, and it does not replace one.
