// Click-to-forward: Ctrl-click http://localhost:PORT/... printed by a terminal
// on another machine, and that machine's PORT is forwarded here (portfwd.py)
// and the link opens in the browser, rewritten if a different local port had
// to be used. Links from this computer's own terminals pass through untouched.

import { exec, notify, appHome } from "herdr";
import { platform } from "os";

// No cx in a link handler, so no cx.open_url: use the platform's opener. Each gets the URL as one
// argument with no shell in between; the path comes from a remote terminal's output, so never cmd.exe.
const openUrl = (url) => {
  if (/[\s\x00-\x1f\x7f]/.test(url)) return Promise.resolve();
  const os = platform();
  const [cmd, args] = os === "darwin" ? ["open", [url]]
    : os === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : ["xdg-open", [url]];
  return exec(cmd, args, { timeout: 10000 }).catch(() => {});
};

const LOCAL = /^(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::(\d+))?(.*)$/i;

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || !source.machine) return "pass";
  const m = link.url.match(LOCAL);
  if (!m) return "pass";
  const [, scheme, host, portText, rest] = m;
  const port = portText ? Number(portText) : scheme.toLowerCase() === "https" ? 443 : 80;

  const r = await exec("python3", [`${appHome()}/mods/port-forward/portfwd.py`, "add", source.machine, String(port), "--wait", "20"], { timeout: 28000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
  let fw = null;
  try { fw = r.code === 0 ? JSON.parse(r.stdout) : null; } catch { /* reported below */ }
  if (!fw || fw.error) {
    notify({ title: `Couldn't forward ${source.machine}:${port}`, body: (fw?.error || r.stderr || r.stdout).trim().slice(-300), level: "error" });
    return "handled";
  }
  if (!fw.ready) {
    notify({ title: `Still connecting to ${source.machine}`, body: `localhost:${fw.lport} will reach ${source.machine}:${port} once it's up (hc attach pf-${source.machine}).`, level: "warning" });
  } else if (fw.lport !== port) {
    notify({ title: `${source.machine}:${port} → localhost:${fw.lport}`, body: `Port ${port} was taken here, so it's forwarded to ${fw.lport}.`, level: "info" });
  }
  const url = `${scheme}://${host === "0.0.0.0" ? "localhost" : host}:${fw.lport}${rest}`;
  await openUrl(url);
  return "handled";
}
