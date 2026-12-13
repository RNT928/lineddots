# The virus database

The package gets its database when it is built. The workflow downloads two
files from Sanesecurity:

- <https://ftp.swin.edu.au/sanesecurity/junk.ndb> — spam and phishing text.
- <https://ftp.swin.edu.au/sanesecurity/jurlbl.ndb> — web addresses that spam
  and phishing mail points at.

Both go in `signatures\` inside the package. They are free to use.

If a download fails, the build fails. A package whose engine cannot start is
worse than no package.

## How the mail rules are used

The lines in both files have file type `4`, which means mail. The engine loads
a type `4` rule twice: once for mail, and once for the matcher that runs on
every file type. So a saved page, a text file, a document or a file that comes
out of an archive is checked for the same web addresses.

The engine still counts the rule once. The app shows the real count.

What this does not do: it does not check a web address that you open in a
browser. The engine reads files, not network traffic.

## Add another file

Put a `.ndb`, `.hdb` or `.hsb` file in this folder. The build copies those
files into `signatures\` next to `junk.ndb` and `jurlbl.ndb`. The name must end
in one of the three, or the engine will not load it.

The format of one line in `junk.ndb`:

    Threat.Name:4:*:68657861646563696d616c

That is the threat name, the file type (4 is mail), the offset (`*` is
anywhere), and the bytes to find, written in hexadecimal.
