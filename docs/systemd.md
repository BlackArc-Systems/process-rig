# Run ProcessRig with systemd

The units in [deploy/systemd](../deploy/systemd/) start ProcessRig at boot, log to the journal, and restart after an unexpected exit. The control plane and the optional Docker runner run under separate service accounts.

**Who this is for:** anyone running ProcessRig on Linux. Use the user installer for a workstation or choose system units for a managed Linux host.

## On this page

- [How the pieces fit](#how-the-pieces-fit)
- [Reference](#reference)
- [Workstation or single operator](#workstation-or-single-operator)
  - [Private Tailscale access](#private-tailscale-access)
- [Managed Linux host](#managed-linux-host)
  - [Optional isolated verification runner](#optional-isolated-verification-runner)
- [Logs, upgrades, and recovery](#logs-upgrades-and-recovery)

## How the pieces fit

![Deployment topology: the operator browser reaches the control plane through a TLS proxy or through Tailscale Serve and the tailnet gateway, with an optional separate runner host](assets/deployment-topology.svg)

## Reference

### Service units

| Unit | Role | System unit runs as | User installer |
| --- | --- | --- | --- |
| `processrig.service` | Control plane | `processrig` | Installed |
| `processrig-tailnet.service` | Tailscale gateway | `processrig` | Installed with `--tailscale` |
| `processrig-runner.service` | Docker verification runner | `processrig-runner` (also in the `docker` group) | Not installed |

User units run under your own Linux account.

### Ports

All listeners below are on loopback by default.

| Port | Used by |
| --- | --- |
| `7310` | Control plane (`127.0.0.1:7310`) |
| `7310` | Tailscale Serve HTTPS port |
| `17310` | Tailnet gateway (`127.0.0.1:17310`) |
| `7311` | Verification runner (`127.0.0.1:7311`) |

### Files and directories

| Path | Purpose |
| --- | --- |
| `.env` in the checkout | Settings for the user install |
| `.blackarc/` | Default state directory for the user install |
| `~/.config/processrig/tailnet.env` | Gateway ports, user unit |
| `/opt/processrig` | Checkout for system units |
| `/usr/local/bin/node` | Node.js path used by system units |
| `/var/lib/processrig` | State directory for the system control plane |
| `/etc/systemd/system/` | Where you install system units |
| `/etc/processrig/control-plane.env` | Control-plane settings, system unit |
| `/etc/processrig/tailnet.env` | Gateway ports, system unit |
| `/etc/processrig/runner.env` | Runner settings |

### Environment variables

| Variable | Set in | Value or default |
| --- | --- | --- |
| `BSF_HOST` | Set by `processrig.service` | `127.0.0.1` |
| `BSF_DATA_DIR` | Set by `processrig.service` | `/var/lib/processrig` (user install default: `.blackarc`) |
| `BSF_PORT` | `.env` or `control-plane.env` | `7310` |
| `BSF_TOKEN` | `.env` or `control-plane.env` | Operator token, at least 24 characters. Set before sharing the instance |
| `BSF_SECURE_COOKIE` | `.env` or `control-plane.env` | `true` behind a TLS proxy |
| `BSF_PROJECTS` | `.env` or `control-plane.env` | Optional. Registers local Git checkouts |
| `BSF_RUNNER_URL` | Control plane | Address of the runner |
| `BSF_RUNNER_TOKEN` | `runner.env` and control plane | A strong token, the same on both |
| `BSF_RUNNER_IMAGE` | `runner.env` | Verification image |
| `BSF_TAILNET_HTTPS_PORT` | `tailnet.env` | `7310` |
| `BSF_TAILNET_PROXY_PORT` | `tailnet.env` | `17310` |
| `BSF_TAILNET_APP_PORT` | `tailnet.env` | `7310` |

## Workstation or single operator

1. From a checkout owned by your Linux account, build the app.

   ```sh
   npm ci
   npm run build
   ```

2. Let your user services run without an active login, then install them.

   ```sh
   sudo loginctl enable-linger "$(id -un)"
   ./deploy/systemd/install-user.sh
   ```

3. Check that it is up.

   ```sh
   curl --fail http://127.0.0.1:7310/healthz
   ```

The installer uses the Node binary currently on your path, including a version manager installation. ProcessRig reads the checkout’s `.env` and defaults to `.blackarc/` for state.

> [!NOTE]
> Run the installer again after changing the checkout location or Node binary, then run `systemctl --user restart processrig.service` once active work has finished.

To inspect the service:

```sh
systemctl --user status processrig.service
journalctl --user -u processrig.service -f
```

### Private Tailscale access

1. Install Tailscale, sign this machine in as the operator, and enable HTTPS for the tailnet.
2. Install the gateway and configure Serve.

   ```sh
   ./deploy/systemd/install-user.sh --tailscale
   sudo tailscale serve --bg --https=7310 http://127.0.0.1:17310
   tailscale serve status
   ```

3. Use the HTTPS address printed by Tailscale on another device signed in as the same tailnet user.

The gateway accepts identity headers from Serve on a loopback-only listener and compares the identity with the account that owns the host. [Tailscale Serve and identity headers](https://tailscale.com/docs/features/tailscale-serve#identity-headers)

> [!WARNING]
> Use this mode on a machine whose local users and processes you trust. Keep the app and gateway bound to loopback.

The system gateway unit is also available for a dedicated owner-operated machine. It expects the same Serve configuration. For shared operator groups, put the control plane behind your organization's TLS and access proxy and configure a ProcessRig operator token.

#### Changing ports

Set `BSF_TAILNET_HTTPS_PORT`, `BSF_TAILNET_PROXY_PORT`, and `BSF_TAILNET_APP_PORT` in `~/.config/processrig/tailnet.env` (user unit) or `/etc/processrig/tailnet.env` (system unit) if you change ports. Their defaults are `7310`, `17310`, and `7310`. Match those values in Serve and in the app environment. Keep the configuration file and data directory private.

## Managed Linux host

1. Place the checkout in `/opt/processrig` and build it with `npm ci` and `npm run build`. Provide a readable checkout and keep the release files owned by your deployment account.
2. Provide Node.js 22.13 or newer at `/usr/local/bin/node`. If your Node install uses a different path, override `ExecStart` with a unit drop-in.
3. Create the service account and the settings file.

   ```sh
   sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin processrig
   sudo install -d -m 0700 /etc/processrig
   sudoedit /etc/processrig/control-plane.env
   sudo chmod 0600 /etc/processrig/control-plane.env
   ```

4. Install and start the unit.

   ```sh
   sudo install -m 0644 deploy/systemd/processrig.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now processrig.service
   curl --fail http://127.0.0.1:7310/healthz
   ```

### Configure the control plane

- The unit creates `/var/lib/processrig` for SQLite, workspaces, and managed credentials. Keep `BSF_DATA_DIR` at that location with the supplied unit.
- Configure projects and credentials through `control-plane.env` using one `NAME=value` assignment per line.
- Register Git checkouts from a readable path such as `/srv/git`.
- Place custom factory files and any local MCP server dependencies outside home directories so the service can read them.
- For TLS access set `BSF_SECURE_COOKIE=true` and route the app through the TLS proxy.

See [Control-plane configuration](operations.md).

### Optional isolated verification runner

On the runner host, deploy the same ProcessRig release, install Docker, and make the verification image available locally. The supplied unit expects the release in `/opt/processrig` and Node.js at `/usr/local/bin/node`.

> [!WARNING]
> Grant Docker access only to the runner account. Docker group membership grants control over the Docker daemon, so scope access to a dedicated verification host. [Docker daemon access](https://docs.docker.com/engine/install/linux-postinstall/#manage-docker-as-a-non-root-user)

1. Create the service account and the settings file.

   ```sh
   sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin processrig-runner
   sudo install -d -m 0700 /etc/processrig
   sudoedit /etc/processrig/runner.env
   sudo chmod 0600 /etc/processrig/runner.env
   ```

2. Set `BSF_RUNNER_IMAGE` and a strong `BSF_RUNNER_TOKEN` in `runner.env`.
3. Install and start the unit.

   ```sh
   sudo install -m 0644 deploy/systemd/processrig-runner.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now processrig-runner.service
   ```

4. Set the same token on the control plane along with `BSF_RUNNER_URL`.

The runner listens on `127.0.0.1:7311` by default. Use a TLS proxy for cross-host runner traffic. [Runner configuration](operations.md#verification-runner)

## Logs, upgrades, and recovery

```sh
systemctl status processrig.service
systemctl show processrig.service -p NRestarts
journalctl -u processrig.service -f
```

To upgrade:

1. Finish active runs.
2. Stop the service.
3. Take a consistent backup of the state directory and deployment configuration.
4. Install and build the chosen release.
5. Start the service and check `/healthz`.

> [!IMPORTANT]
> Rollback after a data format change may require restoring the matching pre-upgrade state.

Queued work and approval gates persist. Work interrupted by a crash is recorded as failed and can be reviewed before retrying. Use `systemctl reset-failed processrig.service` after resolving a failed configuration if systemd has reached its start limit.

[Enterprise recovery](enterprise.md#capacity-and-recovery) · [systemd restart behavior](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#Restart=)
