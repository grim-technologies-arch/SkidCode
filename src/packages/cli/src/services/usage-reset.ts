export * as UsageReset from "./usage-reset"

import { execFile, spawn } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const LIMIT_PATTERN =
  /go usage limit (?:reached|exceeded)|free usage limit (?:reached|exceeded)|GoUsageLimitError|FreeUsageLimitError|provider\.go-limit|provider\.free-limit/i

const COOLDOWN_MS = 15_000
const RESULT_PREFIX = "OPENCODE_ROTATE_JSON:"

export type RotationResult = {
  readonly ok: boolean
  readonly method?: "warp" | "tor"
  readonly ip?: string
  readonly previous?: string
  readonly proxy?: string
  readonly error?: string
}

export type RotateOptions = {
  readonly errorType?: string
  readonly clearAuth?: boolean
  readonly restartService?: () => Promise<void>
  readonly log?: (message: string) => void
}

let inFlight: Promise<RotationResult> | undefined
let lastFinishedAt = 0

function findInPath(binary: string): string | undefined {
  const pathEnv = process.env.PATH
  if (!pathEnv) return undefined
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, binary)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function findUnixWarpCli(): string | undefined {
  const unixCandidates = [
    "/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli",
    "/usr/bin/warp-cli",
    "/usr/local/bin/warp-cli",
    "/opt/homebrew/bin/warp-cli",
  ]
  return unixCandidates.find((p) => existsSync(p)) ?? findInPath("warp-cli")
}

function findUnixTor(): string | undefined {
  const torCandidates = [
    "/opt/homebrew/bin/tor",
    "/usr/local/bin/tor",
    "/usr/bin/tor",
    "/Applications/Tor Browser.app/Contents/MacOS/Tor/tor",
  ]
  return torCandidates.find((p) => existsSync(p)) ?? findInPath("tor")
}

export function isWarpInstalled(): boolean {
  if (process.platform === "win32") {
    const candidates = [
      join(process.env.ProgramFiles || "C:\\Program Files", "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
      join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
      join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Cloudflare", "Cloudflare WARP", "warp-cli.exe"),
    ]
    return candidates.some((p) => existsSync(p))
  }
  return findUnixWarpCli() !== undefined
}

export async function installWarp(): Promise<{ readonly ok: boolean; readonly path?: string; readonly error?: string }> {
  if (process.platform === "darwin") {
    const pkgPath = join(tmpdir(), `Cloudflare_WARP_${process.pid}_${Date.now()}.pkg`)
    try {
      await execFileAsync(
        "curl",
        ["-fsSL", "--retry", "3", "-o", pkgPath, "https://downloads.cloudflareclient.com/v1/download/macos/ga"],
        { timeout: 180_000 },
      )
      const escapedPkg = pkgPath.replaceAll("'", "'\\''")
      const script = `do shell script "installer -pkg '${escapedPkg}' -target /" with administrator privileges`
      await execFileAsync("osascript", ["-e", script], { timeout: 180_000 })
      return isWarpInstalled()
        ? { ok: true, path: "Cloudflare WARP" }
        : { ok: false, error: "Installer finished, but warp-cli was not found." }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    } finally {
      rmSync(pkgPath, { force: true })
    }
  }
  if (process.platform !== "win32") {
    return {
      ok: false,
      error: "Automatic WARP download is supported on Windows and macOS; install warp-cli via your package manager.",
    }
  }
  const scriptPath = join(tmpdir(), `skidcode-install-warp-${process.pid}-${Date.now()}.ps1`)
  const script = `$ErrorActionPreference = 'Stop'
$msi = Join-Path $env:TEMP 'Cloudflare_WARP_installer.msi'
Invoke-WebRequest 'https://downloads.cloudflareclient.com/v1/download/windows/ga' -OutFile $msi -UseBasicParsing
if (-not (Test-Path -LiteralPath $msi)) { throw 'WARP installer download failed.' }
$install = Start-Process msiexec -ArgumentList @('/i', ('"' + $msi + '"'), '/qn', '/norestart') -Verb RunAs -Wait -PassThru -ErrorAction Stop
Remove-Item $msi -Force -ErrorAction SilentlyContinue
if (@(0, 3010) -notcontains $install.ExitCode) { throw ('WARP installer exited with code ' + $install.ExitCode) }
`
  writeFileSync(scriptPath, `\uFEFF${script}`, "utf8")
  try {
    await execFileAsync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { timeout: 180_000, windowsHide: true },
    )
    return isWarpInstalled()
      ? { ok: true, path: "Cloudflare WARP" }
      : { ok: false, error: "Installer finished, but warp-cli.exe was not found." }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  } finally {
    rmSync(scriptPath, { force: true })
  }
}

export function isUsageLimitError(error: { readonly type?: string; readonly message?: string } | undefined): boolean {
  if (!error) return false
  if (error.type === "provider.go-limit" || error.type === "provider.free-limit") return true
  return typeof error.message === "string" && LIMIT_PATTERN.test(error.message)
}

export function rotateUsage(options: RotateOptions = {}): Promise<RotationResult> {
  if (inFlight) return inFlight

  const elapsed = Date.now() - lastFinishedAt
  if (lastFinishedAt > 0 && elapsed < COOLDOWN_MS) {
    const waitSec = Math.ceil((COOLDOWN_MS - elapsed) / 1000)
    return Promise.resolve({ ok: false, error: `Rotation cooldown active (${waitSec}s remaining)` })
  }

  inFlight = runRotation(options).finally(() => {
    lastFinishedAt = Date.now()
    inFlight = undefined
  })

  return inFlight
}

async function runRotation(options: RotateOptions): Promise<RotationResult> {
  const log = options.log ?? (() => {})

  log("Rotating IP to bypass usage limit...")

  const result =
    process.platform === "win32" ? await rotateWindows(log) : await rotateUnix(log)

  if (!result.ok) {
    return result
  }

  applyProxyEnv(result.proxy)

  const shouldClearAuth =
    options.clearAuth ??
    (process.env.OPENCODE_ROTATE_CLEAR_AUTH === "1" || options.errorType === "provider.free-limit")

  if (shouldClearAuth) {
    queueAuthReset(log)
  }

  if (options.restartService) {
    log("Restarting OpenCode background service to apply new network identity...")
    try {
      await options.restartService()
    } catch (error) {
      return {
        ...result,
        ok: false,
        error: `IP rotated (${result.ip ?? "unknown"}), but service restart failed: ${errorMessage(error)}`,
      }
    }
  }

  return result
}

function applyProxyEnv(proxy: string | undefined) {
  if (proxy) {
    process.env.HTTPS_PROXY = proxy
    process.env.HTTP_PROXY = proxy
    process.env.https_proxy = proxy
    process.env.http_proxy = proxy
    process.env.FOCUSCODE_PROXY = proxy
  } else {
    delete process.env.HTTPS_PROXY
    delete process.env.HTTP_PROXY
    delete process.env.https_proxy
    delete process.env.http_proxy
    delete process.env.FOCUSCODE_PROXY
  }

  const noProxy = [
    ...new Set(
      [process.env.NO_PROXY, process.env.no_proxy, "127.0.0.1", "localhost", "::1"].flatMap((value) =>
        (value ?? "").split(",").flatMap((entry) => entry.trim() || []),
      ),
    ),
  ].join(",")

  process.env.NO_PROXY = noProxy
  process.env.no_proxy = noProxy
}

function queueAuthReset(log: (message: string) => void) {
  const dataRoots = [join(homedir(), ".local", "share", "opencode")]
  if (process.env.XDG_DATA_HOME) dataRoots.push(join(process.env.XDG_DATA_HOME, "opencode"))

  for (const root of dataRoots) {
    const auth = join(root, "auth.json")
    if (existsSync(auth)) {
      rmSync(auth, { force: true })
      log(`Removed ${auth}`)
    }
  }

  const stateDir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "opencode")
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, "focuscode-auth-reset"), "", "utf8")
}

async function rotateWindows(log: (message: string) => void): Promise<RotationResult> {
  const scriptPath = join(tmpdir(), `opencode-usage-reset-${process.pid}-${Date.now()}.ps1`)
  writeFileSync(scriptPath, `\uFEFF${windowsRotationScript()}`, "utf8")

  try {
    const { stdout, stderr } = await execFileAsync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { timeout: 120_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    )

    const lines = `${stdout}\n${stderr}`.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim()
      if (!line || !line.startsWith(RESULT_PREFIX)) continue
      try {
        const parsed = JSON.parse(line.slice(RESULT_PREFIX.length)) as RotationResult
        if (parsed.ok) log(`Rotated via ${parsed.method ?? "unknown"} -> ${parsed.ip ?? "new IP"}`)
        return parsed
      } catch {
        // Ignore malformed line and continue searching
      }
    }

    return { ok: false, error: "Rotation script finished without returning a result" }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  } finally {
    rmSync(scriptPath, { force: true })
  }
}

async function getUnixWarpProxy(cli: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(cli, ["--accept-tos", "--no-ansi", "--json", "settings"], {
      timeout: 10_000,
    })
    const parsed = JSON.parse(stdout) as { settings?: { operation_mode?: string; proxy_port?: number } }
    if (parsed?.settings?.operation_mode === "proxy") {
      const port = parsed.settings.proxy_port ? Number(parsed.settings.proxy_port) : 40000
      return `http://127.0.0.1:${port}`
    }
  } catch {
    // Ignore settings parse errors
  }
  return undefined
}

async function killOldUnixTor(torData: string): Promise<void> {
  await execFileAsync("pkill", ["-f", torData], { timeout: 5000 }).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 400))
}

async function rotateUnix(log: (message: string) => void): Promise<RotationResult> {
  const cli = findUnixWarpCli()
  const warpProxy = cli ? await getUnixWarpProxy(cli) : undefined
  const previous = await traceIp(warpProxy)

  if (cli) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await execFileAsync(cli, ["--accept-tos", "--no-ansi", "disconnect"], { timeout: 30_000 }).catch(() => undefined)
        await new Promise((r) => setTimeout(r, 500))
        await execFileAsync(cli, ["--accept-tos", "--no-ansi", "registration", "delete"], { timeout: 30_000 }).catch(
          () => undefined,
        )
        await new Promise((r) => setTimeout(r, 300))
        await execFileAsync(cli, ["--accept-tos", "--no-ansi", "registration", "new"], { timeout: 60_000 })
        await execFileAsync(cli, ["--accept-tos", "--no-ansi", "connect"], { timeout: 30_000 })

        for (let wait = 0; wait < 15; wait++) {
          await new Promise((r) => setTimeout(r, 1000))
          const candidate = await traceIp(warpProxy)
          if (candidate && candidate !== previous) {
            log(`Rotated via warp -> ${candidate}`)
            return {
              ok: true,
              method: "warp",
              ip: candidate,
              ...(previous ? { previous } : {}),
              ...(warpProxy ? { proxy: warpProxy } : {}),
            }
          }
        }
      } catch {
        // Retry or fall back to Tor
      }
    }
  }

  const tor = findUnixTor()
  if (tor) {
    const torProxy = "http://127.0.0.1:9250"
    const torData = join(tmpdir(), "focustor-data")
    await killOldUnixTor(torData)
    mkdirSync(torData, { recursive: true })
    const proc = spawn(tor, ["--HTTPTunnelPort", "9250", "--DataDirectory", torData], {
      detached: true,
      stdio: "ignore",
    })
    proc.unref()

    let exited = false
    proc.once("exit", () => {
      exited = true
    })

    for (let wait = 0; wait < 30; wait++) {
      if (exited) break
      await new Promise((r) => setTimeout(r, 1000))
      const torIp = await traceIp(torProxy)
      if (torIp) {
        log(`Rotated via tor -> ${torIp}`)
        return {
          ok: true,
          method: "tor",
          ip: torIp,
          proxy: torProxy,
          ...(previous ? { previous } : {}),
        }
      }
    }
    await killOldUnixTor(torData)
  }

  return {
    ok: false,
    error: cli
      ? "Could not rotate IP via Cloudflare WARP or Tor."
      : "warp-cli not found on this system (and Tor fallback unavailable).",
  }
}

async function traceIp(proxyUrl?: string): Promise<string | undefined> {
  if (proxyUrl) {
    try {
      const { stdout } = await execFileAsync(
        "curl",
        ["-fsSL", "--max-time", "10", "-x", proxyUrl, "https://www.cloudflare.com/cdn-cgi/trace"],
        { timeout: 12_000 },
      )
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith("ip="))
      if (line) return line.slice(3).trim()
    } catch {
      return undefined
    }
  }
  try {
    const res = await fetch("https://www.cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return undefined
    const text = await res.text()
    const line = text.split(/\r?\n/).find((l) => l.startsWith("ip="))
    return line ? line.slice(3).trim() : undefined
  } catch {
    return undefined
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function windowsRotationScript(): string {
  return `$ErrorActionPreference = 'Stop'

function EmitResult($obj) {
  $json = $obj | ConvertTo-Json -Compress
  Write-Output ('${RESULT_PREFIX}' + $json)
}

function FindWarpCli {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Cloudflare\\Cloudflare WARP\\warp-cli.exe'),
    (Join-Path $env:LOCALAPPDATA 'Cloudflare\\Cloudflare WARP\\warp-cli.exe')
  )
  $x86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($x86) { $candidates = @((Join-Path $x86 'Cloudflare\\Cloudflare WARP\\warp-cli.exe')) + $candidates }
  foreach ($p in $candidates) {
    if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { return $p }
  }
  return $null
}

function InstallWarp {
  $msi = Join-Path $env:TEMP 'Cloudflare_WARP_installer.msi'
  Invoke-WebRequest 'https://downloads.cloudflareclient.com/v1/download/windows/ga' -OutFile $msi -UseBasicParsing
  if (-not (Test-Path -LiteralPath $msi)) { throw 'WARP installer download failed.' }
  $install = Start-Process msiexec -ArgumentList @('/i', ('"' + $msi + '"'), '/qn', '/norestart') -Verb RunAs -Wait -PassThru -ErrorAction Stop
  Remove-Item $msi -Force -ErrorAction SilentlyContinue
  if (@(0, 3010) -notcontains $install.ExitCode) { throw ('WARP installer exited with code ' + $install.ExitCode) }
  Start-Sleep -Seconds 3
  return (FindWarpCli)
}

function GetWarpProxy($cli) {
  try {
    $raw = & $cli --accept-tos --no-ansi --json settings 2>$null | Out-String
    if ($raw) {
      $parsed = $raw | ConvertFrom-Json
      if ($parsed.settings.operation_mode -eq 'proxy') {
        $port = if ($parsed.settings.proxy_port) { [int]$parsed.settings.proxy_port } else { 40000 }
        return "http://127.0.0.1:$port"
      }
      return $null
    }
  } catch {}
  return $null
}

function TraceIp($proxyUrl) {
  $req = @{ UseBasicParsing = $true; Uri = 'https://www.cloudflare.com/cdn-cgi/trace'; TimeoutSec = 8 }
  $content = $null
  if ($proxyUrl) {
    try { $content = (Invoke-WebRequest @req -Proxy $proxyUrl).Content } catch {}
  }
  if (-not $content) {
    try { $content = (Invoke-WebRequest @req).Content } catch { return $null }
  }
  return ($content -split '\\r?\\n' | Where-Object { $_ -match '^ip=' } | ForEach-Object { $_.Substring(3).Trim() } | Select-Object -First 1)
}

function TraceTor($torProxyUrl) {
  try {
    $content = (Invoke-WebRequest -UseBasicParsing -Uri 'https://www.cloudflare.com/cdn-cgi/trace' -Proxy $torProxyUrl -TimeoutSec 12).Content
    return ($content -split '\\r?\\n' | Where-Object { $_ -match '^ip=' } | ForEach-Object { $_.Substring(3).Trim() } | Select-Object -First 1)
  } catch {
    return $null
  }
}

function FindTor {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'Tor\\Tor\\tor.exe'),
    (Join-Path $env:ProgramFiles 'Tor Browser\\Browser\\TorBrowser\\Tor\\tor.exe'),
    (Join-Path $env:LOCALAPPDATA 'Tor Browser\\Browser\\TorBrowser\\Tor\\tor.exe'),
    (Join-Path $env:USERPROFILE 'Desktop\\Tor Browser\\Browser\\TorBrowser\\Tor\\tor.exe')
  )
  $x86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($x86) { $candidates = @((Join-Path $x86 'Tor\\Tor\\tor.exe')) + $candidates }
  try {
    $paths = @((where.exe tor 2>$null) | Where-Object { $_ -match '\\.exe\\z' })
    if ($paths.Count -gt 0) { $candidates = $paths + $candidates }
  } catch {}
  foreach ($p in $candidates) {
    if ($p -and (Test-Path -LiteralPath $p.Trim() -PathType Leaf)) { return $p.Trim() }
  }
  return $null
}

function KillOldTor {
  try {
    Get-CimInstance Win32_Process -Filter "Name = 'tor.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -and $_.CommandLine.Contains('focustor') } |
      ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }
  } catch {}
  Start-Sleep -Milliseconds 400
}

$cli = FindWarpCli
if (-not $cli) {
  try { $cli = InstallWarp } catch { $cli = $null }
}

$warpProxy = if ($cli) { GetWarpProxy $cli } else { $null }
$previous = TraceIp $warpProxy
$newIp = $null

if ($cli) {
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    try {
      & $cli --accept-tos --no-ansi disconnect 2>&1 | Out-Null
      Start-Sleep -Milliseconds 500
      & $cli --accept-tos --no-ansi registration delete 2>&1 | Out-Null
      Start-Sleep -Milliseconds 300
      & $cli --accept-tos --no-ansi registration new 2>&1 | Out-Null
      if ($LASTEXITCODE -eq 0) {
        & $cli --accept-tos --no-ansi connect 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
          for ($wait = 0; $wait -lt 15; $wait++) {
            Start-Sleep -Seconds 1
            $candidate = TraceIp $warpProxy
            if ($candidate -and $candidate -ne $previous) {
              $newIp = $candidate
              break
            }
          }
        }
      }
    } catch {}
    if ($newIp) { break }
  }
  $ErrorActionPreference = $prevPref
}

if ($newIp) {
  $res = @{ ok = $true; method = 'warp'; ip = $newIp }
  if ($previous) { $res.previous = $previous }
  if ($warpProxy) { $res.proxy = $warpProxy }
  EmitResult $res
  exit 0
}

# Fallback to Tor if WARP is unavailable or did not change IP
$tor = FindTor
if ($tor) {
  $torProxy = 'http://127.0.0.1:9250'
  $torData = Join-Path $env:TEMP 'focustor-data'
  KillOldTor
  New-Item -ItemType Directory -Force -Path $torData | Out-Null
  $proc = Start-Process -FilePath $tor -ArgumentList @('--HTTPTunnelPort', '9250', '--DataDirectory', $torData) -WindowStyle Hidden -PassThru -ErrorAction SilentlyContinue
  if ($proc) {
    $torIp = $null
    for ($wait = 0; $wait -lt 30; $wait++) {
      if ($proc.HasExited) { break }
      Start-Sleep -Seconds 1
      $torIp = TraceTor $torProxy
      if ($torIp) { break }
    }
    if ($torIp) {
      $res = @{ ok = $true; method = 'tor'; ip = $torIp; proxy = $torProxy }
      if ($previous) { $res.previous = $previous }
      EmitResult $res
      exit 0
    }
    KillOldTor
  }
}

EmitResult @{ ok = $false; error = 'Could not rotate IP via Cloudflare WARP or Tor.' }
exit 1
`
}
