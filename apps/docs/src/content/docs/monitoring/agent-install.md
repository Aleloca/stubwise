---
title: Installing the agent
description: "Install the Stubwise monitoring agent on a Linux host: install Docker (Ubuntu/Debian, RHEL/Fedora, Alpine), run the container, and verify the connection — with troubleshooting, updates and uninstall."
---

The monitoring agent is a small **Docker container** you run on each host you
want to watch. It reads host metrics and service state locally and **pushes**
them to Stubwise over HTTPS — see [Server monitoring](/docs/monitoring/) for the
model. This page walks through installing it on a Linux host.

## Prerequisites

- A **Linux host** (the agent reads `/proc` and `/sys`, which are Linux-only).
- **Outbound HTTPS** access from the host to your Stubwise instance. No inbound
  port is opened on the monitored host.
- **Docker** installed and running (see below).
- The **server key**, obtained when you register the server in Stubwise (see
  [Getting the key](#getting-the-key)).

## Install Docker

If Docker is already installed, check it with:

```bash
docker --version
```

Otherwise install it for your distribution. The quickest path on most systems is
Docker's convenience script:

```bash
curl -fsSL https://get.docker.com | sh
```

Prefer the distro-native route below if you want packages managed by your own
package manager.

### Ubuntu / Debian

The convenience script above works. For the official apt repository instead:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
  -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io
```

On Debian replace `ubuntu` with `debian` in the two URLs.

### RHEL / CentOS / Fedora

Add Docker's repository and install with `dnf`:

```bash
sudo dnf -y install dnf-plugins-core
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io
sudo systemctl enable --now docker
```

On Fedora use the `fedora` repo URL
(`https://download.docker.com/linux/fedora/docker-ce.repo`).

### Alpine

Docker is in the community repository:

```bash
sudo apk add docker
sudo rc-update add docker default
sudo service docker start
```

### Rootless and the `docker` group

By default Docker's socket is owned by `root:docker`, so the commands above use
`sudo`. To run `docker` as a non-root user, add that user to the `docker` group
(`sudo usermod -aG docker "$USER"`, then log out and back in). Note that this
grants root-equivalent access on the host.

Docker can also run **rootless** (the daemon under your own user). The agent
works there too — just make sure the container can reach the Docker socket your
rootless daemon exposes (typically `/run/user/$(id -u)/docker.sock`); adjust the
socket path in the run command accordingly.

## Run the agent

Register the server in Stubwise first (see [Getting the key](#getting-the-key))
to obtain the exact command with your URL and key already filled in. It looks
like this:

```bash
docker run -d --name stubwise-agent --restart unless-stopped --user 0 \
  --group-add "$(stat -c %g /var/run/docker.sock)" \
  -v /proc:/host/proc:ro -v /sys:/host/sys:ro -v /:/host/root:ro \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -e STUBWISE_URL=https://your-instance.example.com \
  -e STUBWISE_SERVER_KEY=sk_your_key \
  alelocadev/stubwise-agent
```

Line by line:

- `-d --name stubwise-agent --restart unless-stopped` — run detached, name the
  container so you can manage it later, and restart it on boot or crash (but not
  if you stop it by hand).
- `--user 0` — run the agent as root inside the container. PM2 app names are
  read from the pid files in PM2's home (`~/.pm2/pids`); when PM2 runs as root
  that directory is under `/root`, which other users can't enter, and without
  this flag every app started with `npm run start` would be listed under that
  same command instead of its PM2 name. The filesystem mounts stay
  **read-only**, so the agent can't change files on the host — but it can read
  every file on it (and see the Docker socket note below). If you'd rather not grant that and your PM2 runs as a regular user with a
  home other users can traverse, you can drop the flag.
- `--group-add "$(stat -c %g /var/run/docker.sock)"` — add the container process
  to the **group that owns the Docker socket**. Without `--user 0` the agent runs
  as a non-root user (UID 10001), and without this group its `connect()` to the
  socket fails with **`EACCES`** and Docker containers silently show up as zero
  services. With `--user 0` it isn't needed, but it's harmless to keep.
- `-v /proc:/host/proc:ro` and `-v /sys:/host/sys:ro` — mount the host's `/proc`
  and `/sys` **read-only**; this is where CPU, memory, network and PM2 data come
  from.
- `-v /:/host/root:ro` — mount the host root **read-only** so the agent can read
  disk usage of every mount.
- `-v /var/run/docker.sock:/var/run/docker.sock:ro` — the Docker socket, for
  container discovery and stats. ⚠️ `:ro` on a **socket** does not make the
  Docker API read-only: it stops changes to the socket file, not connections to
  it. Whoever can talk to the socket can use the whole Docker API (start, stop
  and create containers). The agent only **reads** from it — the list of
  containers and their stats — but the mount alone doesn't guarantee that.
- `-e STUBWISE_URL=…` — your Stubwise instance's URL (where samples are pushed).
- `-e STUBWISE_SERVER_KEY=…` — the per-server key from registration.
- `alelocadev/stubwise-agent` — the public image on Docker Hub; `docker run`
  pulls it automatically.

### With fix actions

If you ticked **Let the agent run fix actions** when you created the server
(or regenerated its key), the command has two more lines:

```bash
  -e STUBWISE_OPERATIONS=1 -e STUBWISE_COMMAND_PUBLIC_KEY=… \
  -v stubwise-agent-state:/var/lib/stubwise-agent \
```

- `STUBWISE_OPERATIONS=1` turns on the [fixes](/docs/monitoring/#fixes): the
  agent asks Stubwise for a command, over the same outbound HTTPS, and runs
  it only if it is one of the allowed actions (restart, stop or start a
  container, free up space), for its own server and a container it reports,
  and signed by your instance.
- `STUBWISE_COMMAND_PUBLIC_KEY` is the public key that verifies that
  signature. It is fixed in the command: the agent never downloads it.
- The `stubwise-agent-state` volume keeps the commands already seen, so a
  recreated container can't run one twice.

Without these lines the agent only reads. With them, it uses the Docker
socket to act on containers too — only for the steps of a plan a person
approved. To turn the option on or off later, re-run the install command
with or without it.

The filesystem mounts are **read-only** and the agent never writes to the
host's files. The Docker socket is the exception to "read-only" (see above):
without fix actions the agent uses it only to read, but the socket itself
allows more.

## Getting the key

The server key is minted when you **register the server** and is shown **only
once**:

1. With `monitor.manage`, create the server with **New server**, from
   **Project → Servers** or from **Administration → Servers** (see
   [Adding a server](/docs/monitoring/#adding-a-server)). For an existing
   server, open it and use **Settings → Regenerate key**.
2. Stubwise shows the **Agent key** and the full `docker run` command under
   **Install the agent on the server**, the key already filled in. Copy it
   now — **"This key is shown only now."**: it is stored hashed and can't be
   retrieved later. If you lose it, regenerate the key (the old one stops
   working at once) and re-run the container.

## Verify and troubleshoot

The server leaves **Waiting for the agent** within about a minute of the
agent's first push.
Watch the container's logs:

```bash
docker logs -f stubwise-agent
```

If things don't line up:

- **Server stays "Never connected"** — the agent isn't reaching Stubwise. Check
  `docker logs stubwise-agent` for connection errors, confirm `STUBWISE_URL` is
  correct and reachable from the host (`curl -I "$STUBWISE_URL"`), and make sure
  the host's **outbound firewall** allows HTTPS to it.
- **No Docker containers listed** — the agent can't read the Docker socket
  (`EACCES`). Confirm the `--group-add "$(stat -c %g /var/run/docker.sock)"` was
  part of the run command and that the socket path matches your setup (rootless
  Docker uses a different path).
- **PM2 apps missing** — PM2 is discovered by scanning `/proc`, so the
  `/proc` mount must be present (`-v /proc:/host/proc:ro`). The agent does not
  report PM2 restart counts.
- **PM2 apps listed as `npm run start` (or `app.js`)** — the agent can't read
  PM2's pid files, so it falls back to the process command line. Make sure the
  run command includes `--user 0` (required when PM2 runs as root).

## Update

Pull the latest image and recreate the container:

```bash
docker pull alelocadev/stubwise-agent

# the key can't be retrieved from Stubwise: read URL and key from the running container
ENVS=$(docker inspect stubwise-agent --format '{{range .Config.Env}}{{println .}}{{end}}')
URL=$(echo "$ENVS" | sed -n 's/^STUBWISE_URL=//p')
KEY=$(echo "$ENVS" | sed -n 's/^STUBWISE_SERVER_KEY=//p')
echo "$URL ${KEY:0:6}…"   # both must be set before going on

docker rm -f stubwise-agent
# re-run the docker run command above with -e STUBWISE_URL="$URL" -e STUBWISE_SERVER_KEY="$KEY"
```

With fix actions, read `STUBWISE_OPERATIONS` and `STUBWISE_COMMAND_PUBLIC_KEY`
the same way and keep the `stubwise-agent-state` volume.

## Uninstall

Stop and remove the container:

```bash
docker rm -f stubwise-agent
```

Without fix actions this leaves no state behind on the host; with them, also
remove the volume (`docker volume rm stubwise-agent-state`). To also stop
monitoring the server in Stubwise, open it and use **Settings → Delete
server**.
