// Dev containers: links running VS Code dev containers to this Herdr app, and relays messages
// from them to Herdr terminals that accept them.
//
// Linking is opt-in per compose project (the Allow button; kept in shared "devcontainers.allow").
// Containers you haven't allowed are only listed; the mod changes nothing about them.
//
// Containers on other computers are found through the Docker contexts you turn on (Docker hosts,
// kept in shared "devcontainers.hosts"); they're reached with `docker --context <name> exec`.
//
// For every running, allowed container labelled devcontainer.config_file:
//  1. adds it as Herdr machine <alias>, reached with `docker exec` (no sshd, no published port),
//     and pairs again when a rebuild changed its herdr-core identity or its container name
//  2. installs /usr/local/bin/herdr-send in it, and ~/.local/bin/herdr-send on this computer
//  3. lists it in ~/.local/state/herdr-bus/machines.json, and keeps the relay (relay.py, the hc
//     terminal "herdr-bus") running, which delivers what herdr-send writes
// Every step is idempotent, bounded by a timeout, and skips what it can't do yet.

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, appHome, checking, readTextFile, writeTextFile, notify, theme, shared, setShared } from "herdr";

const ALLOW = "devcontainers.allow";
// Allowed when the mod was first installed; later changes come from the Allow / Stop linking buttons.
const FIRST_ALLOWED = [];
const allowed = () => (Array.isArray(shared(ALLOW)) ? shared(ALLOW) : FIRST_ALLOWED);
// The user each compose project is reached as, when it isn't the dev container's own remoteUser.
const USERS = "devcontainers.users";
const chosenUsers = () => (shared(USERS) && typeof shared(USERS) === "object" ? shared(USERS) : {});
// Docker contexts searched besides the current one.
const HOSTS = "devcontainers.hosts";
const hosts = () => (Array.isArray(shared(HOSTS)) ? shared(HOSTS) : []);
const POLL_MS = 60_000;
const MOD_DIR = `${appHome()}/mods/devcontainers`;
const BUS_DIR = `${home()}/.local/state/herdr-bus`;
// Machines this mod added: by docker exec, or over ssh by its earlier versions (<alias>-dc).
const VIA = /^docker (?:--context ([\w.-]+) )?exec -i -u [\w.-]+ ([\w.-]+) sh -c$/;
const SAFE = /^[\w.-]+$/; // context, user and container names go into a shell line

const parse = (s, fallback) => {
  try { return JSON.parse(s); } catch { return fallback; }
};
// ctx "" is the current Docker context (this computer, normally).
const docker = (ctx, args, timeout = 30_000) => exec("docker", ctx ? ["--context", ctx, ...args] : args, { timeout });
const via = (c) => `docker ${c.ctx ? `--context ${c.ctx} ` : ""}exec -i -u ${c.user} ${c.id} sh -c`;
// Where a container runs, as allow / user / running keys: "web" here, "build-box/web" on a Docker host.
const key = (ctx, name) => (ctx ? `${ctx}/${name}` : name);

// Docker contexts other than the current one: the hosts you can turn on.
async function contexts() {
  const r = await docker("", ["context", "ls", "--format", "{{.Name}} {{.Current}}"], 10_000);
  return r.stdout.split("\n").map((l) => l.split(" ")).filter(([n, cur]) => n && cur !== "true").map(([n]) => n);
}

// Running dev containers in context ctx, and the short name each goes by.
async function discover(ctx) {
  // shortcut: a down host costs up to 15 s per sync; poll hosts separately if that becomes noticeable.
  const ps = await docker(ctx, ["ps", "--filter", "label=devcontainer.config_file", "--format", "{{.Names}}"], 15_000);
  if (ps.code !== 0) throw new Error(ps.stderr.trim().split("\n").pop() || "no answer within 15 s");
  const names = ps.stdout.split("\n").filter(Boolean);
  if (!names.length) return [];
  const all = parse((await docker(ctx, ["inspect", ...names])).stdout, []);
  return all.map((i) => {
    const labels = i.Config.Labels ?? {};
    const meta = parse(labels["devcontainer.metadata"] ?? "[]", []);
    const u = [...meta].reverse().find((m) => m.remoteUser || m.containerUser);
    const name = i.Name.replace(/^\//, "");
    const defaultUser = u?.remoteUser ?? u?.containerUser ?? "vscode";
    const project0 = labels["com.docker.compose.project"] ?? labels["devcontainer.config_file"].split("/").slice(-3, -2)[0];
    const user = chosenUsers()[key(ctx, project0)] ?? defaultUser;
    // Earlier versions named containers by their alias on the herdr-mesh network; Compose also lists
    // the service name ("app") there, so that one is skipped.
    const meshAlias = (i.NetworkSettings.Networks?.["herdr-mesh"]?.Aliases ?? [])
      .find((a) => a !== name && !i.Id.startsWith(a) && a !== labels["com.docker.compose.service"]);
    const project = project0;
    const alias = (labels["herdr.machine"] ?? meshAlias ?? (ctx ? `${ctx}-` : "") + project.replace(/_devcontainer$/, ""))
      .toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32);
    return {
      id: name,
      ctx,
      key: key(ctx, name),
      project: key(ctx, project),
      allowed: allowed().includes(key(ctx, project)),
      user,
      defaultUser,
      alias,
      problems: SAFE.test(user) && SAFE.test(name) && (!ctx || SAFE.test(ctx)) ? [] : [`unsupported context, user or container name: ${ctx} ${user} ${name}`],
    };
  });
}

// Make sure this computer's machine list has `c.alias` reaching the container. Replaces a machine
// this mod added earlier when it no longer answers as this container, but never one whose
// container is still running: a project picks its own name, and mustn't take over another's.
// `seen` holds the contexts listed this sync: an unreachable host's containers may still be running.
async function ensureMachine(list, c, running, seen) {
  const target = via(c);
  const m = list.find((x) => x.name === c.alias);
  const v = VIA.exec(m?.target ?? "");
  const ours = m && (m.target === `${c.alias}-dc` || (v && (key(v[1], v[2]) === c.key || (seen.has(v[1] ?? "") && !running.has(key(v[1], v[2]))))));
  if (m && m.target !== target && !ours) return `name taken by ${m.target}`;
  if (m && m.target === target && (m.state === "connected" || m.state === "connecting" || (c.core && m.id === c.core))) return m.state ?? "unknown";
  if (m) await exec("hc", ["machine", "rm", c.alias]);
  const r = await exec("hc", ["machine", "add", "--via", target, "--name", c.alias, "--install", "--json"], { timeout: 180_000 });
  return r.code === 0 ? (m ? "paired again" : "added") : (parse(r.stdout, null)?.error?.message ?? r.stderr.trim() ?? "add failed");
}

// The container's login users (root and uid 1000 up, with a login shell): what "Connect as" offers.
async function loginUsers(c) {
  const r = await docker(c.ctx, ["exec", c.id, "sh", "-c", "getent passwd 2>/dev/null || cat /etc/passwd"]);
  const users = r.stdout.split("\n").map((l) => l.split(":"))
    .filter(([name, , uid, , , , shell]) => SAFE.test(name ?? "") && (uid === "0" || (+uid >= 1000 && +uid < 65534)) && !/(nologin|false)$/.test(shell ?? ""))
    .map(([name]) => name);
  return [...new Set([c.defaultUser, ...users, c.user])].filter((x) => SAFE.test(x));
}

// The container's herdr-core identity, if it has one.
async function coreId(c) {
  const r = await docker(c.ctx, ["exec", "-u", c.user, c.id, "sh", "-c", "cat ~/.local/state/herdr-core/default/core.json 2>/dev/null"]);
  return parse(r.stdout.trim(), null)?.id ?? null;
}

async function installSender(c, script) {
  const r = await docker(c.ctx, ["exec", "-u", "root", "-e", `S=${script}`, c.id, "sh", "-c",
    `f=/usr/local/bin/herdr-send; [ "$(cat $f 2>/dev/null)" = "$S" ] || { printf '%s\\n' "$S" > $f.tmp && chmod 755 $f.tmp && mv $f.tmp $f; }`]);
  if (r.code !== 0) c.problems.push(`herdr-send: ${r.stderr.trim()}`);
}

async function installHostSender(script) {
  const f = `${home()}/.local/bin/herdr-send`;
  const have = await readTextFile(f);
  if (have === script + "\n") return;
  await exec("mkdir", ["-p", `${home()}/.local/bin`]);
  await writeTextFile(f, script + "\n", have);
  await exec("chmod", ["755", f]);
}

// The relay follows the listed machines; it's the hc terminal "herdr-bus", started when missing
// and something is linked. The list is written even when empty, so Stop linking takes effect.
async function ensureRelay(machines) {
  await exec("mkdir", ["-p", BUS_DIR]);
  const file = `${BUS_DIR}/machines.json`;
  const want = JSON.stringify(machines, null, 2) + "\n";
  const have = await readTextFile(file);
  if (have !== want) await writeTextFile(file, want, have);
  const ls = parse((await exec("hc", ["ls", "--label", "herdr-bus-relay=1", "--json"])).stdout, {});
  if (ls.terminals?.length) return "running";
  if (!Object.keys(machines).length) return "off";
  if ((await readTextFile(`${MOD_DIR}/relay.py`)) == null) return `can't start: relay.py is missing from ${MOD_DIR}`;
  const r = await exec("hc", ["run", "--bg", "--no-parent", "--name", "herdr-bus", "--label", "herdr-bus-relay=1", "--json",
    "--", "python3", `${MOD_DIR}/relay.py`]);
  return r.code === 0 ? "started" : `can't start: ${r.stderr.trim() || r.stdout.trim()}`;
}

export default class DevContainers extends View {
  init(_props, cx) {
    this.cs = [];
    this.msg = "starting…";
    if (checking()) return;
    if (!Array.isArray(shared(ALLOW))) setShared(ALLOW, FIRST_ALLOWED);
    cx.timer.every(POLL_MS, (cx) => this.sync(cx));
    this.sync(cx);
  }

  sync(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.contexts = await contexts();
        // A host that's off or unreachable only loses its own containers.
        const found = await Promise.all(["", ...hosts().filter((h) => this.contexts.includes(h))].map((ctx) =>
          discover(ctx).then((cs) => ({ ctx, cs }), (e) => ({ err: `${ctx || "this computer"}: ${e?.message ?? e}` }))));
        const cs = found.flatMap((f) => f.cs ?? []);
        this.hostErrors = found.map((f) => f.err).filter(Boolean);
        // Two running containers wanting one name get neither: the name is what messages are stamped with.
        for (const c of cs) {
          const twin = cs.find((o) => o !== c && o.alias === c.alias);
          if (twin) c.problems.push(`machine name ${c.alias} is also wanted by ${twin.key}; set a herdr.machine label`);
        }
        const running = new Set(cs.map((c) => c.key));
        const seen = new Set(found.filter((f) => f.cs).map((f) => f.ctx));
        const live = cs.filter((c) => c.allowed && !c.problems.length);
        const machines = {};
        if (live.length) {
          const script = (await readTextFile(`${MOD_DIR}/herdr-send`))?.trimEnd();
          const list = parse((await exec("hc", ["machine", "ls", "--json"])).stdout, {}).machines ?? [];
          for (const c of live) {
            c.users = await loginUsers(c);
            c.core = await coreId(c);
            c.host = await ensureMachine(list, c, running, seen);
            if (c.host === "added" || c.host === "paired again") {
              notify({ title: `${c.alias}: ${c.host}`, body: "Dev container linked to Herdr", level: "success" });
            }
            if (!["connected", "connecting", "added", "paired again"].includes(c.host)) continue;
            if (script) await installSender(c, script);
            else c.problems.push(`herdr-send is missing from ${MOD_DIR}`);
            machines[c.alias] = via(c);
          }
          if (script) await installHostSender(script);
        }
        this.relay = await ensureRelay(machines);
        this.cs = cs;
        this.msg = (cs.length ? `synced ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "no dev containers running") +
          ` · relay ${this.relay}`;
      } catch (e) {
        this.msg = `sync failed: ${e?.message ?? e}`;
      }
      this.busy = false;
      cx.notify();
    });
  }

  // Allow or stop linking a compose project, then sync. Stopping keeps the Herdr machine.
  setAllowed(c, on, cx) {
    const list = allowed().filter((p) => p !== c.project);
    setShared(ALLOW, on ? [...list, c.project] : list);
    for (const x of this.cs) if (x.project === c.project) x.allowed = on;
    this.sync(cx);
  }

  // Search Docker context ctx for dev containers, or stop searching it. Stopping keeps its machines.
  setHost(ctx, on, cx) {
    setShared(HOSTS, on ? [...hosts().filter((h) => h !== ctx), ctx] : hosts().filter((h) => h !== ctx));
    this.sync(cx);
  }

  // Reach a compose project as `user`; the next sync re-adds its machine as that user.
  setUser(c, user, cx) {
    const map = { ...chosenUsers() };
    if (user === c.defaultUser) delete map[c.project];
    else map[c.project] = user;
    setShared(USERS, map);
    for (const x of this.cs) if (x.project === c.project) x.user = user;
    this.sync(cx);
  }

  render() {
    const t = theme();
    const ok = (s) => ["connected", "connecting", "added", "paired again"].includes(s);
    const line = (text, color = t.muted) => div().text_color(color).truncate().child(text);
    const button = (id, label, onClick) => div().id(id).flex_none().px(10).py(3).rounded(5).border(1).border_color(t.border)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
    const row = (c) => {
      const good = !c.problems.length && ok(c.host);
      const dot = !c.allowed ? t.dim : this.busy && !c.host ? t.working : good ? t.done : t.blocked;
      return v_flex().id(`dc-${c.key}`).gap(3).p(12).rounded(6).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(div().size(8).rounded(4).flex_none().bg(dot))
          .child(div().font_semibold().text_color(t.foreground).child(c.alias))
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`${c.key} · ${c.user}`))
          .child(c.allowed
            ? button(`dc-off-${c.key}`, "Stop linking", (_e, cx) => this.setAllowed(c, false, cx))
            : button(`dc-on-${c.key}`, "Allow", (_e, cx) => this.setAllowed(c, true, cx))))
        .when(!c.allowed, (el) => el.child(line(
          `Not linked. Allowing adds it as a Herdr machine and lets it message terminals that accept messages (project ${c.project}).`)))
        .when(c.allowed, (el) => el
          .when((c.users ?? []).length > 1, (el) => el.child(h_flex().gap(6).items_center().flex_wrap()
            .child(div().text_color(t.dim).child("Connect as"))
            .children(c.users.map((u) => {
              const on = u === c.user;
              return div().id(`dc-user-${c.key}-${u}`).px(8).py(1).rounded(5).border(1)
                .border_color(on ? t.foreground : t.border).text_color(on ? t.foreground : t.muted)
                .when(!on, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.setUser(c, u, cx)))
                .child(u + (u === c.defaultUser ? " (default)" : ""));
            }))))
          .child(line(`Herdr machine: ${c.host ?? "—"}`))
          .children(c.problems.map((p) => line(p, t.blocked))));
    };
    return v_flex().size_full().p(16).gap(10).bg(t.background).text_size(13).text_color(t.muted)
      .child(h_flex().gap(10).items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Dev containers"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.msg))
        .child(div().id("dc-sync").flex_none().px(10).py(3).rounded(5).border(1).border_color(t.border).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.sync(cx))
          .child(this.busy ? "Syncing…" : "Sync")))
      .child(line("Adds the dev containers you allow as Herdr machines, and relays their herdr-send messages. Syncs every minute.", t.dim))
      .when((this.contexts ?? []).length > 0, (el) => el.child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().text_color(t.dim).child("Docker hosts"))
        .children(this.contexts.map((h) => {
          const on = hosts().includes(h);
          return div().id(`dc-host-${h}`).px(8).py(1).rounded(5).border(1).cursor_pointer()
            .border_color(on ? t.foreground : t.border).text_color(on ? t.foreground : t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.setHost(h, !on, cx))
            .child((on ? "✓ " : "") + h);
        }))))
      .children((this.hostErrors ?? []).map((e) => line(e, t.blocked)))
      .children(this.cs.map(row));
  }
}
