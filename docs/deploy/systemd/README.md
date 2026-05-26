# systemd units — keep flux.graphics up

These three `systemctl --user` services keep the public Qwen endpoint
(`https://flux.graphics`) alive and self-healing on the WSL2 box. They replace the
old failure mode where `ngrok` ran as an unsupervised foreground process and died
on session close / WSL idle (the edge then returned `ERR_NGROK_3200`
"endpoint offline").

```
flux.graphics ──ngrok──> :8088 (qwentize ui) ──proxy──> :8080 (llama-server)
   ngrok-flux.service      qwentize-ui.service        qwentize-llama.service
```

| Unit | Does | Restart |
|------|------|---------|
| `qwentize-llama.service` | `llama-server` on :8080 — Qwen3.6-27B-Q4_K_M, ngram-cache spec | always |
| `qwentize-ui.service` | `qwentize ui` on :8088 — Aurum UI + proxy of `/v1`, `/stats`, `/bench` | always |
| `ngrok-flux.service` | ngrok tunnel `https://flux.graphics → :8088` | always |

Ordering: ui `After`/`Wants` llama; ngrok `After`/`Wants` ui. All are decoupled by
`Restart=always`, so any one can restart without taking the others down.

## Install
```bash
mkdir -p ~/.config/systemd/user
cp qwentize-llama.service qwentize-ui.service ngrok-flux.service ~/.config/systemd/user/
loginctl enable-linger "$USER"          # survive logout (one-time)
systemctl --user daemon-reload
systemctl --user enable --now qwentize-llama qwentize-ui ngrok-flux
```
Prereqs: ngrok configured with an authtoken + the reserved domain
(`~/.config/ngrok/ngrok.yml`); the `qwentize` binary built at
`/home/moest/qwentize/qwentize`; CUDA resolvable by `llama-server` (it is, via the
binary's rpath + `/usr/local/cuda` + `/usr/lib/wsl/lib` — no `LD_LIBRARY_PATH`
needed). Paths in the units are absolute to `/home/moest`; adjust if relocated.

## Manage
```bash
systemctl --user status qwentize-llama qwentize-ui ngrok-flux
systemctl --user restart ngrok-flux            # rotate the tunnel
journalctl --user -u ngrok-flux -f             # tunnel logs (--log=stdout)
journalctl --user -u qwentize-llama -n 50      # model server logs
```

## Survive a Windows reboot / `wsl --shutdown`
systemd + linger covers crashes, terminal close, and logout — but **not** a full
WSL shutdown, because the WSL VM only runs when something launches it. Add a
Windows Scheduled Task at logon to boot WSL (which then auto-starts these enabled
services). Run in an **elevated Windows** PowerShell/cmd (confirm the distro name
with `wsl -l -v` first — here it's `Ubuntu-26.04`):

```
schtasks /create /tn "wsl-flux-tunnel" /sc onlogon /rl highest /f ^
  /tr "wsl.exe -d Ubuntu-26.04 -u moest -e true"
```

`-e true` boots the distro (systemd starts → the three enabled services start →
their long-running processes keep the VM alive), then exits. For headless /
no-login boot, instead create the task with **"Run whether user is logged on or
not"** in Task Scheduler's GUI.

## Coverage
- ✅ process crash, terminal/session close, logout, normal WSL idle — auto-restart (verified: kill all three → public endpoint back in ~6s).
- ✅ model server crash — `qwentize-llama` restarts it (~18s to reload the 16 GB model).
- ⚠️ Windows reboot / `wsl --shutdown` — needs the Scheduled Task above.
