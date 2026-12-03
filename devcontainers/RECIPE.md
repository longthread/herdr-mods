# Dev containers

A pane that lists your running VS Code dev containers and adds the ones you
allow to this Herdr app as machines, reached with `docker exec`. It also runs a
small relay so that agents inside those containers can message Herdr terminals
that accept messages, with `herdr-send`. Linking is opt-in per compose project.

![Dev containers](preview.png)

## What you see

One pane, top to bottom, 16px padding, 10px between rows, 13px text in the
theme's `muted` color on `background`:

- **Header row:** "Dev containers" (15px, semibold, `foreground`); then the
  sync status in `dim` ("starting…", "synced 14:05 · relay running", "no dev
  containers running · relay running" or "sync failed: …"), truncated; then a
  **Sync** button on the right (10×3px padding, 5px radius, 1px `border`; it
  reads "Syncing…" while a sync runs).
- **One line of help** in `dim`: "Adds the dev containers you allow as Herdr
  machines, and relays their herdr-send messages. Syncs every minute."
- **Engine row:** "Engine" in `dim`, then:
  - with Docker and Podman both installed, a **Docker** and a **Podman**
    button, styled like the Connect as buttons, the one in use not
    clickable;
  - with only one, "Docker (the only one on this computer)" or the Podman
    equivalent, in `foreground`;
  - with neither, "None found: install Docker or Podman" in `blocked`.
- **Hosts row** (hidden when there are none): "Hosts" in `dim`, then one small
  button per Docker context other than the current one, and per running Incus
  instance ("<instance> (Incus)"), styled like the Connect as buttons.
  Turned-on hosts show "✓ <name>" with a `foreground` border and text.
- **Error lines** in `blocked`, one per host that failed: "<host>: <the last
  error line, or 'no answer within 15 s'>". Hosts are named "Docker here",
  "Podman here", a context name, or "<instance> (<user>)".
- **One card per running dev container** (12px padding, 6px radius, `surface`
  fill, 1px `border`). Its first line has an 8px status dot, the machine name
  (semibold, `foreground`), then `<container name> · <user> · <engine>` in `dim`. The container name
  is prefixed `<context>/` on a Docker host and `incus:<instance>:<user>/` in
  an Incus instance. A
  **Stop linking** or **Allow** button sits at the right.
  - Allowed cards add a **Connect as** row: "Connect as" in `dim`, then one
    small button per login user (8×1px padding, 5px radius, 1px border), with
    the default marked "(default)". The chosen user's button has a
    `foreground` border and text and isn't clickable. The others have a
    `border`-colored border and `muted` text, and `hover` on hover. The row is
    hidden when there's only one user. Then the card shows "Herdr machine:
    <state>" and any problems in `blocked`.
  - Cards that aren't allowed show one line instead: "Not linked. Allowing
    adds it as a Herdr machine and lets it message terminals that accept
    messages (project <compose project>)."

## How it behaves

- **The status dot:**
  - `dim`: not allowed.
  - `working`: a sync is running and the container has no machine state yet.
  - `done`: no problems, and the machine is connected, connecting, added or
    paired again.
  - `blocked`: anything else.
- **Syncing:** a sync runs on open, then every 60 seconds, and on **Sync**. A
  sync never overlaps another one.
- **Allow / Stop linking** apply to the whole compose project, and the choice
  is kept in shared state `devcontainers.allow`. Stop linking takes the
  container off the relay's list at the next sync, which runs at once. The
  Herdr machine stays.
- **Where it looks:** each sync first installs `herdr-hop` as
  `~/.local/bin/herdr-hop` (when it differs). It then runs
  `herdr-hop --hosts` (`{docker, podman, incus}`), and `docker context ls`
  when Docker is installed. It searches all of these at once:
  - **this computer's engine:** the only one installed, or the one picked in
    shared state `devcontainers.engine` (`"docker"` by default, or
    `"podman"`);
  - **the Docker contexts** turned on in shared state `devcontainers.hosts`;
  - **the Incus instances** turned on there, as `"incus:<instance>"`. For
    each, `herdr-hop --users <instance>` gives the instance's engine (Podman,
    else Docker) and its users (root, and uid 1000–65533 with a login shell).
    Each user is a host `incus:<instance>:<user>`.

  A failing host only loses its own cards. Host ids are `""` (Docker here),
  `podman:`, `<context>` and `incus:<instance>:<user>`.
- **Reaching a host:**
  - Docker: `docker [--context <name>] …`.
  - Podman and Incus: `~/.local/bin/herdr-hop <host> …`. That's also the via
    command: `<home>/.local/bin/herdr-hop <host> exec -i -u <user> <container> sh -c`.
  - Machine names get a prefix: `<context>-` or `<instance>-` (the
    `herdr.machine` label still wins).
  - Allow and user choices are keyed `<host>/<project>`.
- **herdr-hop** (Python 3):
  - It execs the chain, so stdin and stdout are the engine's and killing it
    ends the chain.
  - For Incus, it runs `incus exec <instance> --mode non-interactive --user
    <uid> --group <gid> --env HOME=<home> --env XDG_RUNTIME_DIR=/run/user/<uid>
    --cwd <home> -- <engine> …`. It looks up the uid, gid, home and engine
    once per login, cached in `$XDG_RUNTIME_DIR/herdr-hop/`.
  - When the process lacks the `incus-admin` (or `incus`) group but
    `/etc/group` lists the user, it wraps the whole command in
    `sg <group> -c 'exec …'`.
- **Each sync works on every running container labelled
  `devcontainer.config_file`.** For the allowed ones, in this order:
  1. adds the container as Herdr machine `<name>` with
     `hc machine add --via 'docker exec -i -u <dev user> <container> sh -c' --name <name> --install`.
     It pairs again when the machine isn't connected and the container's
     herdr-core identity changed (a rebuild), or when its container name
     changed. It also replaces a machine of the same name that this mod added
     over SSH (target `<name>-dc`). It shows a "<name>: added" toast;
  2. installs `herdr-send` as `/usr/local/bin/herdr-send`, as root, only when
     the file differs. When anything is linked, it also installs it as
     `~/.local/bin/herdr-send` on this computer;
  3. writes `~/.local/state/herdr-bus/machines.json`
     (`{ "<name>": "<via command>" }`, the connected ones only, `{}` when
     there are none). This happens on every sync, even with nothing linked;
  4. when something is linked and `relay.py` exists, starts the relay if no
     live terminal carries the label `herdr-bus-relay=1`:
     `hc run --bg --no-parent --name herdr-bus --label herdr-bus-relay=1 -- python3 <mod folder>/relay.py`.
- Every step is idempotent, has a timeout, and leaves a problem line on the
  card instead of stopping the others.
- **Connect as:** the users offered are the container's `getent passwd` (else
  `/etc/passwd`) entries with uid 0 or 1000–65533, a shell other than
  `nologin`/`false`, and a name matching `[A-Za-z0-9_.-]+`. The default user
  and the current user are always offered. Clicking one stores it in shared
  state `devcontainers.users` (`{ "<compose project>": "<user>" }`; choosing
  the default removes the entry) and syncs. The new target makes
  `ensureMachine` remove the machine and add it again as that user.
- **The machine name** is the container's `herdr.machine` label. Failing that,
  it's the container's alias on the `herdr-mesh` network, which earlier
  versions used (not the container name, id or compose service name). Failing
  that, it's the compose project without `_devcontainer`. In every case it's
  lowercased, runs of other characters become `-`, and it's cut to 32
  characters.
- **Messages:**
  - `herdr-send <to> <text>` subscribes to `hc events --doc bus-out-<id>`
    in its own container. Once subscribed, it writes the document through
    `hc connect` (`doc.set`, version 0) as `{to, from: $HC_TERMINAL_ID, b64}`,
    then waits up to 30 seconds for version 2. It prints the `result`, deletes
    the document, and exits 0 only on "delivered".
  - The relay follows `hc events --doc "bus-out-*"` on this computer's own
    core (the origin is then just the sender's terminal) and in every listed
    machine through its via command. It re-reads `machines.json` when the file
    changes, checked every 5 seconds, and reconnects a stream 5 seconds after
    it ends.
  - For each new document the relay:
    1. resolves `to`. `t7` or a name is a terminal on this computer, and
       `machine/t7` must name a listed machine. `#topic` is refused for now,
       and resolving returns a list so topics can map to labelled terminals
       later;
    2. checks the recipient's label `herdr-bus=on`, and that `terminal.get`
       shows an agent (`status.app`) whose state is `idle` or `working`;
    3. strips control characters other than tab and newline, and caps the
       text at 4000 characters;
    4. sends `[herdr-bus from <origin>] <text>`, plus a line
       `(reply with: herdr-send <origin> "<message>")` unless the sender's
       terminal is unknown, with `terminal.send`,
       passing that state as `if` and never `force`. Each hc call times out
       after 20 seconds, under `herdr-send`'s 30;
    5. writes `result` ("delivered" or "not delivered: <why>") back with
       `doc.set` at version 1.

## Built from

- `mods/devcontainers/main.js` (a `View`), `mod.json`
  `{ "place": "none", "title": "Dev containers" }`, `relay.py` (Python 3
  standard library only), `herdr-send` (POSIX `sh`, `base64`, `od`,
  `mkfifo`) and `herdr-hop` (Python 3 standard library only). There are no
  props and no keys.
- **From `herdr`:** `exec`, `home`, `appHome`, `checking`, `readTextFile`,
  `writeTextFile`, `notify`, `theme`, `shared`, `setShared`. From `gpui-kit`:
  `View`, `div`; from `gpui-base`: `h_flex`, `v_flex`. Timers: `cx.timer.every`;
  async work: `cx.spawn`.
- **Programs it runs:** `docker` (`ps`, `inspect`, `exec`, `context ls`),
  `herdr-hop` (which runs `podman`, `incus`, `sg`), `hc`
  (`machine ls/add/rm`, `ls`, `run`) and `mkdir`. The relay runs `hc connect`
  (`terminal.get`, `terminal.send`, `doc.get`/`doc.set` with `on`) and the via
  commands.
- **Files it writes outside its folder:** `~/.local/state/herdr-bus/machines.json`,
  `~/.local/bin/herdr-send` and `~/.local/bin/herdr-hop` on this computer,
  and `/usr/local/bin/herdr-send` in allowed containers.

## Watch out

- **Security:**
  - A linked container is a Herdr machine, so this computer can run anything
    in it.
  - A container can only send text, and only to terminals labelled
    `herdr-bus=on`, here or in another linked container.
  - The relay stamps the machine part of the sender from the stream the
    message came on. The terminal part is self-reported.
  - Text can still talk an agent into things, so opt terminals in sparingly.
  - Nothing is linked until you click Allow (`FIRST_ALLOWED` is `[]`).
- **Never deliver to a bare shell.** The text plus Enter would run as a
  command (`[herdr-bus from …] x; touch file` runs `touch`). Hence the agent
  check, and the `if` that makes hc refuse when the agent exited in between.
- **Names are chosen by projects.** Running containers that want the same
  machine name all get a problem line and none is linked. A machine with a
  `docker exec` target is replaced only when its container is this one or
  isn't running.
- **The context, user and container names go into a shell line** (the via
  command). Cards whose names aren't `[A-Za-z0-9_.-]+` show a problem and
  aren't linked.
- **Docker hosts and Incus instances are opt-in.** Access to a computer's Docker amounts to root
  on it, and a context can point anywhere, so contexts are listed but never
  searched until turned on. The "this one or isn't running" check compares
  `<context>/<container>`, and counts a container as not running only when its
  context was listed in this sync. So neither a same-named container on
  another host nor an unreachable host lets another project take over a
  machine.
- **Incus instances run as root** when `incus exec` is used. The mod looks
  inside only the instances you turn on, and `herdr-hop` validates instance
  and user names before they reach a command line.
- **Group membership:** a process started before you joined `incus-admin`
  (herdr-core and its terminals, the relay too) doesn't have it. `herdr-hop`
  then goes through `sg`, which reads `/etc/group`, so it never prompts.
- **Rootless Podman in an instance** needs `/run/user/<uid>`, so the user
  needs lingering enabled.
- **Killing a stream:** the relay starts each stream as
  `exec <via> '<command>'`. Without `exec`, killing the shell leaves
  `docker exec` running, and an unlisted container keeps getting its
  messages through. Killing `docker exec` doesn't end the process it started
  in the container, so the stream also ends when its stdin closes:
  `exec 3<&0; hc events … & p=$!; (cat <&3 >/dev/null; kill $p) & wait $p`.
  The relay opens stdin as a pipe, so killing the stream closes it.
- **Document events carry no snapshot:** a subscriber only sees documents
  written after it subscribed. That's why `herdr-send` writes only after its
  own subscription answers, and why messages sent while the relay is down fail
  instead of waiting.
- **The relay outlives the pane.** It's an hc terminal, so it keeps running
  after the pane closes. If it stops, it's started again by the next sync,
  which needs the pane open. `hc run --keep` would restart a shell, not the
  relay, so it isn't used.
- **Each user has its own herdr-core.** Switching users swaps the machine
  onto that user's core. Terminals started as the other user keep running in
  the container, but Herdr doesn't show them.
- **Limits:** the default user comes from `devcontainer.metadata`
  (`remoteUser`/`containerUser`, default `vscode`). A machine name already
  taken by another target shows "name taken by …". `hc machine add --install`
  waits up to 180 seconds per machine. Image-based dev containers get a new
  container name on rebuild, so they're paired again.

## Done when

- `herdr-app check mods/devcontainers` passes.
- With no dev containers running, the pane says "no dev containers running ·
  relay …".
- A running dev container shows a `dim` card saying "Not linked…" and an
  **Allow** button, and `hc machine ls` doesn't list it.
- After **Allow**, within one sync:
  - `hc machine ls` lists `<name>` as connected, with a `docker exec` target;
  - the card's dot is `done`;
  - `hc ls --label herdr-bus-relay=1` shows the relay.
- With a Docker context turned on under **Hosts**, a dev container on
  that computer gets a card named `<context>-<project>`. After **Allow**,
  `hc machine ls` shows it with a `docker --context <context> exec` target.
  With the host unreachable, the pane shows its error line and the local cards
  still sync.
- With an Incus instance turned on under **Hosts**, a Podman dev container of
  one of its users gets a card named `<instance>-<project>` with engine
  `podman`. After **Allow**, `hc machine ls` shows it connected with a
  `herdr-hop incus:<instance>:<user> exec …` target. A second sync changes
  nothing.
- With Docker and Podman both installed, the **Engine** row offers both, and
  picking Podman lists Podman's containers instead of Docker's.
- With `hc label t7 herdr-bus=on` on a terminal running an agent, running
  `herdr-send t7 hi` in the container
  prints "delivered to t7", and `t7` receives `[herdr-bus from <name>/…] hi`.
- To a terminal without the label, `herdr-send` exits 1 with "doesn't accept
  messages". To a labelled terminal running only a shell, it exits 1 with "has
  no agent ready to read it", and nothing runs.
- After **Stop linking**, `herdr-send` from that container exits 1 with "no
  answer from the herdr-bus relay", and `hc machine ls` still lists the
  machine.
