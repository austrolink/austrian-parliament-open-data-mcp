# Security policy

## Supported versions

Security fixes go into the latest version on the `main` branch.

## Report a vulnerability

Do not report a vulnerability in a public issue. Use the private vulnerability reporting of GitHub:

1. Open the [Security tab](https://github.com/austrolink/austrian-parliament-open-data-mcp/security) of the repository.
2. Select **Report a vulnerability**.
3. Describe the problem, the affected version, and the steps to reproduce it.

The maintainer examines each report and tells you the result.

## Scope

The server only reads public data from `www.parlament.gv.at` and writes a cache in the user's cache directory. It does
not store credentials. Problems with the data or the website of the Parliament are not vulnerabilities of this
project. Report them to the Parliament.
