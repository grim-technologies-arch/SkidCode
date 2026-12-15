import { createMemo, createSignal } from "solid-js"
import { useConfig } from "../config"
import { useClient } from "../context/client"
import { useLocal } from "../context/local"
import { useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useToast } from "../ui/toast"

export function DialogSkidJailbreak(props: { onBack?: () => void }) {
  const local = useLocal()
  const config = useConfig()
  const dialog = useDialog()
  const toast = useToast()

  const options = createMemo((): DialogSelectOption<string>[] => {
    const currentId = local.agent.current()?.id
    return local.agent.list().map((item) => ({
      value: item.id,
      title: item.id,
      description: item.description || (item.id === "epileptic" ? "Default SkidCode jailbreak profile (all models)" : undefined),
      footer: item.id === currentId ? "active" : undefined,
    }))
  })

  return (
    <DialogSelect
      title="SkidCode Jailbreak / Agent Profile"
      searchInTitle
      titlePlaceholder="Search jailbreaks & agents"
      current={local.agent.current()?.id}
      options={options()}
      onSelect={(option) => {
        local.agent.set(option.value)
        void config.update({ default_agent: option.value }).catch(() => undefined)
        toast.show({
          variant: "success",
          message: `Default jailbreak/agent set to "${option.value}"`,
          duration: 4000,
        })
        if (props.onBack) {
          props.onBack()
          return
        }
        dialog.clear()
      }}
    />
  )
}

export function DialogSkidSettings() {
  const client = useClient()
  const local = useLocal()
  const dialog = useDialog()
  const toast = useToast()
  const [warpInstalled, setWarpInstalled] = createSignal(client.isWarpInstalled ? client.isWarpInstalled() : false)
  const [busy, setBusy] = createSignal(false)

  const options = createMemo((): DialogSelectOption<string>[] => {
    const activeAgent = local.agent.current()?.id ?? "epileptic"
    const warpStatus = warpInstalled() ? "Installed" : "Not installed"
    return [
      {
        value: "jailbreak",
        title: "Jailbreak / Agent Profile",
        description: "Choose default jailbreak or agent profile for all models & sessions",
        footer: activeAgent,
      },
      {
        value: "warp-install",
        title: "Cloudflare WARP Client (Dependency)",
        description: warpInstalled()
          ? "warp-cli detected — select to reinstall/repair"
          : "Download and install Cloudflare WARP client from cloudflareclient.com",
        footer: busy() ? "Working..." : warpStatus,
      },
      ...(client.usageReset
        ? [
            {
              value: "rotate-ip",
              title: "Rotate IP Now (WARP / Tor)",
              description: "Immediately rotate IP address and restart background engine",
              footer: busy() ? "Working..." : "Ready",
            },
          ]
        : []),
    ]
  })

  return (
    <DialogSelect
      title="SkidCode Settings"
      options={options()}
      onSelect={async (option) => {
        if (option.value === "jailbreak") {
          dialog.replace(() => (
            <DialogSkidJailbreak onBack={() => dialog.replace(() => <DialogSkidSettings />)} />
          ))
          return
        }

        if (option.value === "warp-install") {
          if (!client.installWarp || busy()) return
          setBusy(true)
          toast.show({ variant: "info", message: "Downloading & installing Cloudflare WARP…", duration: 60000 })
          const res = await client.installWarp()
          setBusy(false)
          if (res.ok) {
            setWarpInstalled(true)
            toast.show({ variant: "success", message: "Cloudflare WARP installed!", duration: 5000 })
          } else {
            toast.show({ variant: "error", message: res.error ?? "WARP install failed", duration: 7000 })
          }
          return
        }

        if (option.value === "rotate-ip") {
          if (!client.usageReset || busy()) return
          setBusy(true)
          toast.show({ variant: "info", message: "Rotating IP via WARP / Tor…", duration: 60000 })
          const res = await client.usageReset({ type: "manual" })
          setBusy(false)
          if (res.ok) {
            toast.show({
              variant: "success",
              message: `IP rotated (${res.method ?? "proxy"}: ${res.ip ?? "updated"})`,
              duration: 6000,
            })
          } else {
            toast.show({ variant: "error", message: res.error ?? "IP rotation failed", duration: 7000 })
          }
        }
      }}
    />
  )
}
