import { spawn, spawnSync } from "node:child_process";

function escapeXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapePsSingle(str) {
  return String(str ?? "").replace(/'/g, "''");
}

function truncateText(str, maxLen) {
  const clean = String(str ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function buildWindowsPowerShellScript(title, message) {
  const safeTitleXml = escapeXml(truncateText(title, 80));
  const safeMsgXml = escapeXml(truncateText(message, 220));
  const safeTitlePs = escapePsSingle(truncateText(title, 60));
  const safeMsgPs = escapePsSingle(truncateText(message, 200));

  const toastXml = `<toast duration="short"><visual><binding template="ToastGeneric"><text>${safeTitleXml}</text><text>${safeMsgXml}</text></binding></visual></toast>`;
  const toastXmlPs = escapePsSingle(toastXml);

  return `
$ErrorActionPreference = 'Stop'
try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml('${toastXmlPs}')
  $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
  $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
} catch {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $icon = New-Object System.Windows.Forms.NotifyIcon
    $icon.Icon = [System.Drawing.SystemIcons]::Information
    $icon.BalloonTipTitle = '${safeTitlePs}'
    $icon.BalloonTipText = '${safeMsgPs}'
    $icon.Visible = $true
    $icon.ShowBalloonTip(6000)
    Start-Sleep -Milliseconds 6500
    $icon.Dispose()
  } catch {}
}
`.trim();
}

export function buildNotificationCommand(title, message, platform = process.platform) {
  if (platform === "win32") {
    const ps = buildWindowsPowerShellScript(title, message);
    const encoded = Buffer.from(ps, "utf16le").toString("base64");
    return {
      cmd: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
    };
  }
  if (platform === "darwin") {
    const t = truncateText(title, 80).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const m = truncateText(message, 220).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    return {
      cmd: "osascript",
      args: ["-e", `display notification "${m}" with title "${t}"`],
    };
  }
  return {
    cmd: "notify-send",
    args: [truncateText(title, 80), truncateText(message, 220)],
  };
}

export function sendDesktopNotification(title, message, options = {}) {
  if (options.dryRun) {
    return { dispatched: false, dryRun: true, title, message };
  }
  const { cmd, args } = buildNotificationCommand(title, message, options.platform);
  try {
    if (options.sync) {
      const res = spawnSync(cmd, args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: options.timeoutMs || 8000,
      });
      return { dispatched: res.status === 0, status: res.status, stderr: res.stderr || "" };
    }
    const child = spawn(cmd, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return { dispatched: true };
  } catch (err) {
    return { dispatched: false, error: err?.message || String(err) };
  }
}
