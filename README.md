# herdr-mods

Mods for the [Herdr app](https://herdr.dev), one folder each.

| Mod | What it does |
|---|---|
| [`devcontainers`](devcontainers) | Adds your VS Code dev containers to Herdr with one click per project, and lets agents in them message Herdr terminals. |
| [`port-forward`](port-forward) | Lists the ports listening on the machine you're viewing, and forwards the ones you tick to `localhost` here. Ctrl-click a remote `localhost` link to forward and open it. |
| [`machines`](machines) | Shows whether each Herdr machine is connected, with a **Log in** button and a toast for the ones that need a login. Includes an optional NetBird ssh wrapper so expired SSO logins don't loop. |

And one Claude Code plugin:

| Plugin | What it does |
|---|---|
| [`herdr-bus`](plugins/herdr-bus) | Lets Claude message agents in other Herdr terminals, and handle the messages they send it. |

## devcontainers

A Herdr app pane that lists your running dev containers. For each compose
project you **Allow**, it:

- adds the container as a Herdr machine, reached with `docker exec`, so you
  can open spaces and run agents in it. The container needs no sshd, no
  published port and no changes to its `devcontainer.json`;
- installs `herdr-send` in it and on your computer, so an agent in a
  container can message a terminal on your computer or in another linked
  container, and one on your computer can message a container:
  ```sh
  herdr-send t7 "tests pass on the api branch"
  herdr-send worker/t2 "the schema changed, please regenerate"
  ```

![Dev containers](devcontainers/preview.png)

### Install

Ask the agent in your Herdr app:

> Add the devcontainers mod from github.com/longthread/herdr-mods

Or copy it yourself:

```sh
git clone https://github.com/longthread/herdr-mods
mkdir -p ~/.config/herdr-app/mods/devcontainers
cp herdr-mods/devcontainers/{main.js,mod.json,relay.py,herdr-send,herdr-hop} ~/.config/herdr-app/mods/devcontainers/
herdr-app check ~/.config/herdr-app/mods/devcontainers
```

Then open it as a tab, for example
`herdr-app do tab.new --mod devcontainers --name "dev containers"`, and click
**Allow** on a container's card.

The relay and `herdr-hop` need `python3` on your computer. Inside containers, `herdr-send`
needs `sh`, `base64`, `od`, `mkfifo`, `mktemp`, `sed` and `tr`. Debian and
Ubuntu images have them.

### Messages

- **Receiving is opt-in per terminal.** A terminal accepts messages only when
  it carries the label `herdr-bus=on` and an agent (Claude Code, Codex…) is
  running in it, idle or working. Messages to a bare shell are refused,
  because the shell would run them as commands. Label a terminal like this:
  ```sh
  hc label t7 herdr-bus=on        # a terminal on your computer
  hc label worker/t2 herdr-bus=on  # one in a linked container
  ```
- **Addresses:** `t7` or a terminal name means a terminal on your computer.
  `machine/t7` means one in another linked dev container. Anything else is
  refused.
- **Delivery:** the message is typed into the terminal as
  `[herdr-bus from <origin>] <text>`, followed by a line saying
  `(reply with: herdr-send <origin> "<message>")`, and `herdr-send` exits 0.
  `<origin>` is `<container>/<terminal>`, or just `<terminal>` for one on your
  computer.
  If it can't be delivered, `herdr-send` prints why and exits 1. Examples are a
  terminal that hasn't opted in or has no agent running, an unknown address, or
  the relay not running.
- **Replying:** run the `herdr-send` line from the message, wherever you are.
  The relay runs only while at least one container is linked.
- **Topics** (`#builds`) are planned. Messages to them are refused for now.

How it works: `herdr-send` writes the message as a `bus-out-<id>` document in
its own herdr-core. The relay on your computer, the hc terminal `herdr-bus`,
follows those documents in your computer's core, and in every linked container
through `docker exec`. It delivers each message with your computer's `hc` and writes
the result back into the same document, where `herdr-send` is waiting. Nothing
listens on a port, and nothing polls for messages.

### The herdr-bus Claude Code plugin

It makes messaging easier for Claude Code agents, on your computer and in
containers:

```
/plugin install herdr-bus --marketplace longthread/herdr-mods
```

- **`/herdr-bus:inbox on`** (or `off`): this terminal starts or stops accepting
  messages.
- **`/herdr-bus:send <address> <message>`:** sends a message with
  `herdr-send`.
- **A skill**, so you can just say "tell the agent in api/t2 the schema
  changed". It also tells Claude how to reply.
- **A hook:** when a prompt starts with `[herdr-bus from …]`, it reminds
  Claude that another agent sent it, not you. Claude should act on it only
  when it fits the work you gave it, and never let it widen permissions or
  reveal secrets. This is guidance for Claude, not a security boundary: the
  boundaries are the opt-in label and the agent check.

Both commands are only for you to type. Claude uses the skill instead.

Install it in each container where Claude should handle messages, as well as
on your computer.

### Docker or Podman

The mod works with Docker or Podman on your computer. If it finds only one, it
uses that one, and the **Engine** row says which. If it finds both, the
**Engine** row lets you pick; Docker is the default. Each card shows the
engine its container runs on. Podman is reached through `herdr-hop`, a small
helper the mod installs as `~/.local/bin/herdr-hop`.

### Dev containers in Incus instances

If your dev containers run inside an [Incus](https://linuxcontainers.org/incus/)
VM or container, its running instances appear under **Hosts** as
`<instance> (Incus)`. Click one to search it. The mod looks inside only the
instances you turn on. In each one, it searches the Podman (else Docker)
containers of root and of every user with uid 1000 or above.

- The containers are reached with `herdr-hop`, which runs
  `incus exec <instance> --user <uid> … -- podman exec …`, so nothing is
  installed in the instance and no port is opened.
- Machines are named `<instance>-<project>`, unless the container has a
  `herdr.machine` label. Allow and Connect as choices are kept as
  `incus:<instance>:<user>/<project>`.
- Incus needs the `incus-admin` (or `incus`) group. Herdr's core keeps the
  groups it started with, so if you joined the group later, `herdr-hop` runs
  `incus` through `sg` instead. It does that only when `/etc/group` lists you,
  so it never asks for a password.
- The user inside the instance needs a running user session for rootless
  Podman (`loginctl enable-linger <user>`).
- Being able to run `incus exec` amounts to root in the instance. That's why
  only the instances you turn on are searched.

### Dev containers on other computers

The mod also finds dev containers on another computer through a
[Docker context](https://docs.docker.com/engine/manage-resources/contexts/),
which runs `docker` over your normal ssh:

```sh
docker context create build-box --docker host=ssh://me@build-box
```

The pane lists your Docker contexts under **Hosts**. Click one to search it,
and click again to stop. The mod reaches that computer's containers with
`docker --context build-box exec …`, so nothing is installed on the other
computer and no port is opened. Messages and port forwarding work the same way.
Each container still needs its own **Allow**.

- Remote machines are named `<context>-<project>`, unless the container has a
  `herdr.machine` label.
- Allow and Connect as choices are kept as `<context>/<project>`.
- A host that doesn't answer within 15 seconds gets an error line. It delays
  the sync by that long but doesn't stop the local containers from syncing.
- Being able to use a computer's Docker amounts to root on it. That's why the mod
  searches only the hosts you turn on.
- Every `docker --context` call opens an ssh connection. Turning on
  `ControlMaster auto` and `ControlPersist 10m` for those hosts in
  `~/.ssh/config` makes this much faster.

### Which user it connects as

By default, the mod reaches a container as its dev container user
(`remoteUser`, else `containerUser`, else `vscode`). An allowed card has a
**Connect as** row listing the container's login users, meaning `root` and
users with uid 1000 or above that have a login shell. Click one to re-add the
machine as that user. The choice is kept per compose project.

Each user has its own herdr-core in the container. Terminals started as the
previous user keep running, but Herdr no longer shows them until you switch
back.

### Machine names

A container is named after its compose project, without `_devcontainer`. To
choose the name, add a label to the dev container:

```yaml
# .devcontainer/compose.yml, the dev container's service
labels:
  herdr.machine: api
```

```jsonc
// or, for an image/Dockerfile dev container, in devcontainer.json
"runArgs": ["--label", "herdr.machine=api"]
```

### What the mod does on your computer

Before installing, know that the mod:

- **runs programs:** `docker` or, through `herdr-hop`, `podman` and `incus`
  (`ps`, `inspect`, and `exec` into allowed containers, once as root to
  install `herdr-send`), `hc` (`machine ls/add/rm`, `ls`, `run`) and `mkdir`;
- **installs** `~/.local/bin/herdr-hop` (and `herdr-send` once something is
  linked);
- **adds Herdr machines** named after the allowed containers, reached with
  `docker exec -i -u <dev user> <container> sh -c`. `hc machine add --install`
  copies your `hc` into the container;
- **starts the relay** `relay.py` as the hc terminal `herdr-bus` when it isn't
  running. The relay stays up after you close the pane, and is started again
  by the next sync after it stops;
- **writes** `~/.local/state/herdr-bus/machines.json` (the containers the relay
  takes messages from), `~/.local/bin/herdr-send` on your computer, and
  `/usr/local/bin/herdr-send` in allowed containers;
- **makes no network calls** and **opens no ports**.

### Security model

- **Opt-in per project.** The mod lists every running dev container, but
  changes nothing about one until you click **Allow** for its compose project.
  Nothing is allowed at install.
- **Your computer drives the containers.** A linked container is a Herdr
  machine: Herdr on your computer, and anything that can run `hc` there, can
  run commands in it. That's the same access `docker exec` already gives you.
- **Containers can only send messages.** A container gets no way into your
  computer or into other containers. It can't read or type into terminals,
  list them or run commands. It can only send text to terminals that opted in
  with `herdr-bus=on`, on your computer or in another linked container.
- **The sender is stamped by the relay.** The container name in
  `[herdr-bus from …]` comes from the stream the message arrived on, so it
  can't be forged. The terminal part (`/t3`) is what the container reported.
- **Messages are text, for agents.** The relay strips escape sequences and
  control characters, so a message can't press keys, and it caps messages at
  4000 characters. It types only into a terminal whose agent is idle or
  working, never into a shell or an agent waiting on a question. hc rechecks
  that state as it types. Still, a message is input to an agent: an agent in a
  compromised container can try to talk yours into something. Only opt in
  terminals that should take requests from your containers.
- **Machine names are checked.** A project picks its own name, so two running
  containers that want the same name are both left unlinked, and a container
  never takes over the machine of another running one.
- **Stop linking** removes the container from the relay's list at once, so its
  messages are refused. The Herdr machine stays; remove it with
  `hc machine rm <name>`.

### Upgrading from the SSH version

Earlier versions linked containers over SSH. On the first sync this version
replaces those machines with `docker exec` ones under the same names. It
doesn't remove what the SSH version left behind, so remove it yourself:

- **On your computer:** `~/.ssh/config.d/herdr-devcontainers.conf`, the
  `Include config.d/herdr-devcontainers.conf` line in `~/.ssh/config`,
  `~/.ssh/herdr_mesh_app`, and the Docker network (`docker network rm herdr-mesh`).
- **In each container:** the `# >>> herdr-devcontainers` block in
  `~/.ssh/config`, `~/.ssh/herdr_mesh_app`, the mesh key in
  `~/.ssh/authorized_keys`, and the peer machines (`hc machine rm <peer>`).
- **In your projects:** the published 2222 port and the `herdr-mesh` network.
  sshd is no longer needed, unless you use it for something else.

## port-forward

A **Ports** panel for any Herdr machine: ssh machines, and the `docker exec`
machines that devcontainers adds.

- **Lists ports:** it shows the TCP ports listening on the machine of the
  space you're viewing. Port 22 and random high ports are hidden unless you
  click **Show all**.
- **Forwards ports:** tick a port to forward it to `localhost` on this
  computer, and click the `localhost:<port>` link to open it.
- **Follows links:** Ctrl-click a `http://localhost:<port>` link printed by a
  terminal on another machine. It forwards that port and opens the link,
  using another local port if that one is taken.

### Install

```sh
mkdir -p ~/.config/herdr-app/mods/port-forward
cp herdr-mods/port-forward/{main.js,link.js,portfwd.py,mod.json} ~/.config/herdr-app/mods/port-forward/
herdr-app check ~/.config/herdr-app/mods/port-forward
```

Then open **Ports** from the command palette, or run
`herdr-app do tab.new --mod port-forward --name Ports`.

It needs `python3` on this computer and on the machine whose ports you
forward. Listing works without it, and without `ss`.

### What it does on your computer

- **runs** `sh -c 'ss … || cat /proc/net/tcp …'` on the viewed machine every
  5 seconds, and `python3 portfwd.py` here;
- **starts one helper per machine** you forward from: the hc terminal
  `pf-<machine>`, which holds one connection through the machine's own hc
  target (ssh or `--via`). A small Python program runs on the far end for as
  long as the helper does;
- **listens** on `127.0.0.1` and `::1` only, on the forwarded ports;
- **writes** a control socket per machine under
  `$XDG_RUNTIME_DIR/herdr-portfwd/` (mode 600);
- **opens links** in your browser when you click them.

Forwarding reaches anything listening on that machine, including services
bound to its `127.0.0.1`: the same access the hc machine already gives you.
Any local process can use a forwarded port while it's open.

## machines

A **Machines** panel listing Herdr's other machines and whether each is
connected.

- **Log in:** a machine that needs a login (`needs_login`) gets a **Log in**
  button, and a toast whose click does the same. Herdr's own reconnects run
  ssh without a terminal, so they can't ask for a password or open a browser.
  **Log in** opens a tab that runs `ssh <machine> true`, where ssh can do
  both, then `hc machine login <machine>` to reconnect at once. The tab closes
  by itself when the machine is connected, and stays open otherwise.
- **Reconnect:** the same button reads **Reconnect** for a machine that's
  down for another reason.
- **On your other machines:** each Herdr app only sees the machines its own
  computer has added. Say your laptop has added a server, and the server has
  added a dev container. Then the container's spaces don't show on your
  laptop. This section lists those machines (each connected machine's own
  `hc machine ls`, minus the ones you already have, matched by machine id).
  **Add here** adds one as `<machine>-<name>`. It's reached through that
  machine with `herdr-through`: your computer's own connection to the
  machine, then the command the machine uses for it, looked up on every
  connection (so a rebuilt container needs nothing here). It's the same machine,
  so its spaces and terminals show in both apps. No login is needed beyond
  what reaching the middle machine already takes.

### Install

```sh
mkdir -p ~/.config/herdr-app/mods/machines
cp herdr-mods/machines/{main.js,login,mod.json,herdr-through} ~/.config/herdr-app/mods/machines/
herdr-app check ~/.config/herdr-app/mods/machines
```

Then open **Machines** from the command palette, or run
`herdr-app do tab.new --mod machines --name Machines`. Like every mod, it only
watches while its tab or panel is shown.

### NetBird SSH hosts

When a host's ssh goes through NetBird's SSH with SSO, each new connection
needs a browser login. Herdr's reconnects can't do that login, so they keep
starting new ones: a login request, or a browser tab, every few seconds.
`netbird-ssh-quiet` stops that with a gate: no login window opens until you
let one through.

- **It acts only on ssh without a terminal** (Herdr, `herdr-through`, port
  forwarding, scripts). Your own `ssh` in a terminal is unchanged.
- **It tries NetBird without the browser.** If NetBird wants a login, the
  connection waits as the one pending login request. A newer one takes its
  place, and the older one is refused with "Permission denied", which Herdr
  reads as `needs_login` and retries slowly. After 5 minutes the waiting one
  is refused too.
- **`netbird-ssh-quiet release`** logs in for the waiting host in a process
  of its own: one browser login, then the waiting connection is refused so
  Herdr retries at once and finds the login cached. The waiting connection
  can't log in itself: Herdr's ssh gives up after 10 seconds, and NetBird's
  login callback would go with it. `netbird-ssh-quiet status` shows what's
  waiting and any login in progress.
- **A desktop notification** with a **Log in** button that releases, at most
  once every 30 minutes.

Install it on each computer whose ssh reaches NetBird SSH hosts:

```sh
sh herdr-mods/machines/netbird-ssh-quiet install
```

That copies it to `~/.local/bin` and adds this to `~/.ssh/config` (once,
keeping a backup):

```sh
Match exec "test ! -t 0 </proc/$PPID/fd/0" exec "/usr/bin/netbird ssh detect %h %p"
    ProxyCommand ~/.local/bin/netbird-ssh-quiet %h %p
```

Your `~/.ssh/config` is read before NetBird's generated
`/etc/ssh/ssh_config.d/99-netbird.conf`, so this takes precedence for those
connections.

**For one login to serve Herdr's other connections, NetBird has to keep it.**
By default it keeps none, and then `release` can't help Herdr: the login
serves only its own connection. Run `netbird up --ssh-jwt-cache-ttl 600` on this computer. The far end
refuses tokens older than 10 minutes, so longer doesn't help.

### Layout

```
devcontainers/      main.js, mod.json (the mod), relay.py (the relay), herdr-send (installed on your computer and in containers),
                    herdr-hop (reaches Podman and Incus),
                    RECIPE.md, preview.png
port-forward/       main.js (the panel), link.js (the link handler), portfwd.py (forwarding), mod.json, RECIPE.md
machines/           main.js (the panel), login (opens a login tab), herdr-through (reaches a machine of a machine), mod.json,
                    netbird-ssh-quiet (optional ssh wrapper), RECIPE.md
plugins/herdr-bus/  the Claude Code plugin: skill, commands, the incoming-message hook
.claude-plugin/     marketplace.json, so the repo installs as a plugin marketplace
```
