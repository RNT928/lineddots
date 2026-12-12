# The virus database

The package gets its database when it is built. The workflow downloads one file
from Sanesecurity:

<https://ftp.swin.edu.au/sanesecurity/junk.ndb>

and puts it in `signatures\` inside the package. It is a set of spam and
phishing signatures for the engine, and it is free to use.

If that download fails, the build fails. A package whose engine cannot start is
worse than no package.

## Add another file

Put a `.ndb`, `.hdb` or `.hsb` file in this folder. The build copies those
files into `signatures\` next to `junk.ndb`. The name must end in one of the
three, or the engine will not load it.

The format of one line in `junk.ndb`:

    Threat.Name:4:*:68657861646563696d616c

That is the threat name, the file type (4 is mail), the offset (`*` is
anywhere), and the bytes to find, written in hexadecimal.
