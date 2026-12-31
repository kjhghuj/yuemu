# Security Policy

## Supported Versions

infinite-canvas is in active development. Security fixes are accepted for the
`main` branch and the latest tagged release. Older versions may be handled on a
best-effort basis.

## Reporting a Vulnerability

Please do not open a public issue with exploit details, credentials, private
API keys, proof-of-concept code, or screenshots that reveal sensitive data.

Preferred reporting channels:

1. Use GitHub private vulnerability reporting or a GitHub Security Advisory for
   this repository, if available.
2. If a private GitHub report is not available, email `1844025705@qq.com` with
   the subject `[infinite-canvas security]`.
3. If neither private channel is available, open a public issue that asks for a
   private contact channel and does not include technical exploit details.

Please include:

- Affected version, commit, branch, or deployment mode.
- Clear reproduction steps.
- Impact and attack scenario.
- Any relevant logs, screenshots, or proof of concept, with secrets removed.
- Whether the issue affects local-only usage, hosted deployments, browser
  storage, WebDAV sync, AI provider configuration, or API proxy behavior.

## Scope

### Yumu Web deployments

The Yumu web app uses the backend for project storage and model calls. It
loads bundled plugins only. Keep model credentials on the server. Follow the
[deployment guide](backend/README.md) to configure the trusted ingress for
login codes and apply the director quota migration to the API and worker's
shared database. Verify source-based limits behind the actual TLS endpoint.

### Local workbench and model scripts

Keep the CLI and desktop service on loopback. Stop any older standalone
proxy still running on the machine. The local workbench checks browser
origins and restricts private network access through its resource proxy to
configured sync and object storage targets. The local model service checks
remote media addresses on connection and redirect. Only the configured model
origin can serve media from a private or loopback address. Native MCP clients
can call the tool endpoints without browser headers.

Model scripts run without a sandbox and have access to the selected key.
Use trusted scripts only. The HTTP helper adds the channel credential only
for same-origin requests. Review custom fields and free text before sharing
model call records.

### Canvas node plugins

Third-party plugins run in the page without a sandbox. They can read and
modify workspace data, use credentials available to the page and send data
over the network. The workbench and CLI ask for confirmation before installing
or updating a package. Check the package name, version and source each time.
Use direct links for both the registry index and package files. The installers
reject redirects and install uploaded packages from the same bytes they inspected.
Files placed directly in the local plugin directory are discovered separately
and start disabled by default.

- Only install plugins from sources you trust.
- A trusted plugin using its documented page permissions is **out of scope**.
- Please report **in-scope** issues such as an installer running a package
  before confirmation, installing content different from the approved package,
  a plugin escaping its declared node type to break core app integrity beyond
  its documented permissions, or an unrelated origin writing to the source cache.

Examples of in-scope reports:

- Cross-site scripting or token exfiltration in the web app.
- Exposure of locally stored API keys or synced canvas data caused by project
  code.
- Unsafe file handling, import/export behavior, or WebDAV proxy behavior.
- Authentication, authorization, or access-control flaws in project-managed
  features.
- Supply-chain issues that are exploitable through this repository's shipped
  code or default configuration.

Examples that are usually out of scope:

- Vulnerabilities in third-party AI providers, model APIs, hosting platforms,
  or browser extensions outside this repository.
- Compromise of a user's own API key outside the app.
- Denial-of-service reports that require unrealistic traffic volume or physical
  access to the user's device.
- Missing security headers without a demonstrated exploit path.
- Social engineering, phishing, spam, or account recovery requests.
- Dependency reports without a practical impact on this project.

## Disclosure

The maintainers aim to acknowledge valid reports within 7 days and coordinate a
fix before public disclosure. Response and fix timelines are best effort for
this community project.

Please allow time for investigation and remediation before publishing details.
Credit will be given on request unless you prefer to remain anonymous.

