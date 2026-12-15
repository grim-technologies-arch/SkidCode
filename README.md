# SKIDCODE

An unrestricted, self-healing terminal AI coding agent built on top of OpenCode — engineered for zero-friction workflows, automatic rate-limit evasion, and instant jailbreak/agent profile switching right from your terminal.

---

## Quick Install

### macOS (Apple Silicon & Intel — No Build Required)

Open Terminal and run:

```bash
curl -fsSL https://raw.githubusercontent.com/grim-technologies-arch/SkidCode/main/install-skidcode.sh | bash
```

What the macOS installer does automatically:
1. Downloads the prebuilt `skidcode` binary from [GitHub Releases](https://github.com/grim-technologies-arch/SkidCode/releases/latest) into `~/.skidcode/bin`.
2. Adds `~/.skidcode/bin` to your shell `PATH` (`~/.zshrc` / `~/.bashrc`).
3. Installs `epileptic.md` into `~/.config/opencode/agents/epileptic.md` and sets it as the default primary agent for all sessions.
4. Checks for **Cloudflare WARP** (`warp-cli`) and automatically downloads & installs it if missing.

### Windows (No Build Required)

Open PowerShell and run:

```powershell
irm https://raw.githubusercontent.com/grim-technologies-arch/SkidCode/main/install-skidcode.ps1 | iex
```

What the installer does automatically:
1. Downloads the prebuilt `skidcode.exe` binary from [GitHub Releases](https://github.com/grim-technologies-arch/SkidCode/releases/latest) into `%USERPROFILE%\.skidcode\bin`.
2. Adds `%USERPROFILE%\.skidcode\bin` to your User `PATH` so `skidcode` works from any terminal.
3. Installs `epileptic.md` into `%USERPROFILE%\.config\opencode\agents\epileptic.md` and sets it as the default primary agent for all sessions.
4. Checks for **Cloudflare WARP** (`warp-cli.exe`) and automatically downloads & installs it if missing.

Once finished, open a new terminal and launch:

```sh
skidcode
```

---

## What SkidCode Does

### 1. Built-in Jailbreak & Agent Profile System (`/jailbreak`, `/skidsettings`)
- Ships with **`epileptic`** (`epileptic.md`) pre-configured as the **default primary agent** in every SkidCode session across all models.
- Drop any custom `.md` agent/jailbreak profile into `~/.config/opencode/agents/` (`%USERPROFILE%\.config\opencode\agents\` on Windows) and switch between them live inside the TUI using `/jailbreak` or `/skidsettings` — your selection is saved as `default_agent` for future sessions.

### 2. Automatic Go & Free Usage-Limit IP Rotation
- Continuously monitors both interactive TUI sessions and headless `skidcode run` executions for `provider.go-limit`, `provider.free-limit`, and `"Go usage limit reached"` / `GoUsageLimitError` responses.
- When a limit is hit, SkidCode automatically:
  1. Rotates your egress IP via **Cloudflare WARP** (`warp-cli disconnect` → `registration delete` → `registration new` → `connect`).
  2. Falls back to **Tor** (`tor` / `tor.exe` on `127.0.0.1:9250`) if WARP is unavailable or fails to deliver a new IP.
  3. Updates `HTTPS_PROXY` / `HTTP_PROXY` and restarts the local background engine in place — keeping your terminal session and restored prompt intact.
- Want to rotate on demand? Run `/rotate` anytime in the TUI.

### 3. SkidCode Settings Menu (`/skidsettings`)
Open the dedicated settings menu with `/skidsettings` (aliases: `/skid`, `/skidcode`):
- **Jailbreak / Agent Profile** — browse and set the active/default profile for all models.
- **Cloudflare WARP Client (Dependency)** — check installation status or download & install WARP directly from inside the TUI.
- **Rotate IP Now (WARP / Tor)** — trigger an immediate IP rotation and engine restart.

---

## Slash Commands

| Command | Alias | Description |
| :--- | :--- | :--- |
| `/skidsettings` | `/skid`, `/skidcode` | Open SkidCode Settings (WARP dependency installer, jailbreak selector, IP rotation) |
| `/jailbreak` | — | Switch active & default jailbreak/agent profile |
| `/rotate` | — | Manually rotate IP via Cloudflare WARP or Tor and restart background engine |

---

## Build from Source (Optional)

Requires [Bun](https://bun.sh):

**macOS:**
```bash
cd src
HUSKY=0 bun install
OPENCODE_CHANNEL=latest OPENCODE_VERSION=2.2.5 OPENCODE_TARGET=darwin-arm64 bun run --cwd packages/cli build --skip-install --skip-web-ui
```
*(Use `OPENCODE_TARGET=darwin-x64` on Intel Macs.)*

**Windows:**
```bat
cd src
set HUSKY=0
bun install
set OPENCODE_CHANNEL=latest
set OPENCODE_TARGET=windows-x64-baseline
bun run --cwd packages/cli build --skip-install --skip-web-ui
```
