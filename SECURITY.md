# Security

ProcessRig is a self-hosted control plane for a trusted operator group. Operators on one instance share access to its factories and integrations.

## Supported versions

ProcessRig is a public preview. See the [release notes](docs/release-notes.md) for current versions, and name the version you run in any report.

## Report a vulnerability

Use the repository's **Security → Advisories → Report a vulnerability** form when private reporting is enabled. [GitHub private reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-a-vulnerability)

Include:

- The affected version
- The deployment configuration relevant to the issue
- The observed impact

> [!IMPORTANT]
> Redact credentials, private URLs, repository contents, and user data. Keep security details out of public issues while a fix is being coordinated.

## Deployment hardening checklist

- [ ] Keep ProcessRig bound to loopback by default.
- [ ] For shared access, use a trusted HTTPS proxy.
- [ ] Configure a strong operator token (`BSF_TOKEN`, at least 24 characters).
- [ ] Set `BSF_SECURE_COOKIE=true` behind the proxy.
- [ ] Scope each connected credential to the calls it needs.
- [ ] Protect backups of the data directory. They can contain credential material.
- [ ] Run a remote Docker runner on a separately controlled host, with its own token, over HTTPS.

See [Deployment and access](docs/enterprise.md) and [systemd deployment](docs/systemd.md).
