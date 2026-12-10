param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("list-windows", "inspect-window", "capture-screen", "click-control", "set-control-text", "press-keys")]
  [string]$Action,
  [string]$Title = "",
  [string]$ControlName = "",
  [string]$AutomationId = "",
  [ValidateSet("Enter", "Escape", "Tab", "Shift+Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Ctrl+A", "Ctrl+F", "Ctrl+S")]
  [string]$Key = ""
)

$ErrorActionPreference = "Stop"
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Action -eq "set-control-text") { $Text = [Console]::In.ReadToEnd() }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

if ($Action -eq "capture-screen") {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DotPetCaptureDesktop {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
  [DllImport("user32.dll", SetLastError=true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder info, int length, out int needed);
  [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr handle);
}
'@
  $inputDesktop = [DotPetCaptureDesktop]::OpenInputDesktop(0, $false, 1)
  if ($inputDesktop -eq [IntPtr]::Zero) { throw "无法确认当前桌面是否已解锁，未截图。" }
  try {
    $desktopName = [Text.StringBuilder]::new(256)
    $needed = 0
    if (!([DotPetCaptureDesktop]::GetUserObjectInformation($inputDesktop, 2, $desktopName, $desktopName.Capacity * 2, [ref]$needed)) -or $desktopName.ToString() -ne "Default") { throw "Windows 锁屏或安全桌面不可截图。" }
  } finally { [void][DotPetCaptureDesktop]::CloseDesktop($inputDesktop) }
  $foreground = [DotPetCaptureDesktop]::GetForegroundWindow()
  if ($foreground -ne [IntPtr]::Zero) {
    [uint32]$foregroundProcessId = 0
    [void][DotPetCaptureDesktop]::GetWindowThreadProcessId($foreground, [ref]$foregroundProcessId)
    $foregroundProcess = Get-Process -Id $foregroundProcessId -ErrorAction SilentlyContinue
    if ($foregroundProcess -and $foregroundProcess.ProcessName -match "(?i)^(LogonUI|LockApp|Consent|CredentialUIBroker)$") { throw "Windows 登录、锁屏或安全确认界面不允许捕获画面。" }
  }
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  if ($bounds.Width -lt 1 -or $bounds.Height -lt 1) { throw "当前 Windows 会话没有可捕获的桌面画面。" }
  $scale = [Math]::Min(1.0, 1024.0 / [Math]::Max($bounds.Width, $bounds.Height))
  $width = [Math]::Max(1, [int][Math]::Floor($bounds.Width * $scale))
  $height = [Math]::Max(1, [int][Math]::Floor($bounds.Height * $scale))
  $source = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
  $scaled = [System.Drawing.Bitmap]::new($width, $height)
  $stream = [System.IO.MemoryStream]::new()
  try {
    $sourceGraphics = [System.Drawing.Graphics]::FromImage($source)
    try { $sourceGraphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $source.Size) }
    finally { $sourceGraphics.Dispose() }
    $scaledGraphics = [System.Drawing.Graphics]::FromImage($scaled)
    try {
      $scaledGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $scaledGraphics.DrawImage($source, 0, 0, $width, $height)
    } finally { $scaledGraphics.Dispose() }
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1
    $parameters = [System.Drawing.Imaging.EncoderParameters]::new(1)
    $parameters.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]48)
    $scaled.Save($stream, $codec, $parameters)
    $encoded = [Convert]::ToBase64String($stream.ToArray())
    if ($encoded.Length -gt 280000) { throw "压缩后的桌面截图超过安全大小限制；未发送给模型。" }
    @{ ok = $true; width = $width; height = $height; imageBase64 = $encoded } | ConvertTo-Json -Depth 3 -Compress
    exit 0
  } finally {
    $stream.Dispose()
    $scaled.Dispose()
    $source.Dispose()
  }
}

function Get-ControlTypeName($Element) {
  try { return $Element.Current.ControlType.ProgrammaticName -replace "ControlType\.", "" }
  catch { return "Unknown" }
}

function Get-ElementSummary($Element) {
  try {
    $current = $Element.Current
    $bounds = $current.BoundingRectangle
    return [ordered]@{
      name = ([string]$current.Name).Trim().Substring(0, [Math]::Min(300, ([string]$current.Name).Trim().Length))
      type = Get-ControlTypeName $Element
      automationId = ([string]$current.AutomationId).Substring(0, [Math]::Min(160, ([string]$current.AutomationId).Length))
      enabled = [bool]$current.IsEnabled
      offscreen = [bool]$current.IsOffscreen
      bounds = if ($bounds.IsEmpty) { $null } else { @{ x = [int]$bounds.X; y = [int]$bounds.Y; width = [int]$bounds.Width; height = [int]$bounds.Height } }
    }
  } catch { return $null }
}

$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$topLevel = $desktop.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
$windows = @()
foreach ($element in $topLevel) {
  try {
    $current = $element.Current
    $titleText = ([string]$current.Name).Trim()
    if ($current.IsOffscreen -or !$current.IsEnabled -or !$titleText) { continue }
    $windows += [ordered]@{
      title = $titleText.Substring(0, [Math]::Min(240, $titleText.Length))
      processId = [int]$current.ProcessId
      className = ([string]$current.ClassName).Substring(0, [Math]::Min(120, ([string]$current.ClassName).Length))
      controlType = Get-ControlTypeName $element
    }
  } catch { }
}

if ($Action -eq "list-windows") {
  @{ ok = $true; windows = @($windows | Select-Object -First 60) } | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

$requestedTitle = ([string]$Title).Trim()
if (!$requestedTitle -or $requestedTitle.Length -gt 240) { throw "窗口标题为空或过长。" }
$matches = @($topLevel | Where-Object { try { $_.Current.Name -ceq $requestedTitle -and !$_.Current.IsOffscreen } catch { $false } })
if ($matches.Count -ne 1) { throw "窗口标题必须唯一匹配；当前匹配数量：$($matches.Count)。请先列出窗口并指定完整标题。" }

if ($Action -eq "press-keys") {
  if (!$Key) { throw "按键无效或为空。" }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DotPetDesktopFocus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr handle);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr handle);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, IntPtr processId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool attachState);
  public static bool FocusWindow(IntPtr target) {
    IntPtr foreground = GetForegroundWindow();
    uint currentThread = GetCurrentThreadId();
    uint foregroundThread = GetWindowThreadProcessId(foreground, IntPtr.Zero);
    uint targetThread = GetWindowThreadProcessId(target, IntPtr.Zero);
    bool attachedForeground = foregroundThread != 0 && foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
    bool attachedTarget = targetThread != 0 && targetThread != currentThread && AttachThreadInput(currentThread, targetThread, true);
    try {
      ShowWindow(target, 9);
      BringWindowToTop(target);
      SetForegroundWindow(target);
      SetFocus(target);
      return GetForegroundWindow() == target;
    } finally {
      if (attachedTarget) AttachThreadInput(currentThread, targetThread, false);
      if (attachedForeground) AttachThreadInput(currentThread, foregroundThread, false);
    }
  }
}
'@
  $handle = [IntPtr]$matches[0].Current.NativeWindowHandle
  if ($handle -eq [IntPtr]::Zero) { throw "目标窗口没有可用的 Windows 窗口句柄。" }
  [void][DotPetDesktopFocus]::FocusWindow($handle)
  Start-Sleep -Milliseconds 120
  if ([DotPetDesktopFocus]::GetForegroundWindow() -ne $handle) { throw "目标窗口未能安全置前；没有发送按键。" }
  $sendKey = switch ($Key) {
    "Enter" { "{ENTER}" }; "Escape" { "{ESC}" }; "Tab" { "{TAB}" }; "Shift+Tab" { "+{TAB}" }
    "ArrowUp" { "{UP}" }; "ArrowDown" { "{DOWN}" }; "ArrowLeft" { "{LEFT}" }; "ArrowRight" { "{RIGHT}" }
    "Ctrl+A" { "^a" }; "Ctrl+F" { "^f" }; "Ctrl+S" { "^s" }
    default { throw "按键不在允许范围内。" }
  }
  [System.Windows.Forms.SendKeys]::SendWait($sendKey)
  @{ ok = $true; action = "key-pressed"; key = $Key; verifiedForegroundWindow = $requestedTitle } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

$descendants = $matches[0].FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
if ($Action -in @("click-control", "set-control-text")) {
  $controlName = ([string]$ControlName).Trim()
  $automationId = ([string]$AutomationId).Trim()
  if ([bool]$controlName -eq [bool]$automationId) { throw "必须且只能提供控件名称或 Automation ID 中的一种。" }
  $targets = @($descendants | Where-Object {
    try {
      !$_.Current.IsOffscreen -and $_.Current.IsEnabled -and
        (($controlName -and $_.Current.Name -ceq $controlName) -or ($automationId -and $_.Current.AutomationId -ceq $automationId))
    } catch { $false }
  })
  if ($targets.Count -ne 1) { throw "控件必须在最新窗口状态中唯一匹配；当前匹配数量：$($targets.Count)。请重新观察控件。" }
  $target = $targets[0]
  $current = $target.Current
  $type = Get-ControlTypeName $target
  if ($Action -eq "click-control") {
    $pattern = $null
    if ($target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $pattern.Invoke(); $method = "invoke" }
    elseif ($target.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $pattern.Select(); $method = "select" }
    elseif ($target.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $pattern.Toggle(); $method = "toggle" }
    else { throw "此控件没有可访问的点击操作模式；未执行操作。" }
    @{ ok = $true; action = "clicked"; method = $method; controlType = $type; target = if ($controlName) { $current.Name } else { $current.AutomationId } } | ConvertTo-Json -Depth 4 -Compress
    exit 0
  }
  if ($type -ne "Edit") { throw "只能向 Edit 文本输入控件填写文字。" }
  if ($current.IsPassword -or $current.Name -match "(?i)password|credential|secret|token|api.?key|密码|口令|密钥" -or $current.AutomationId -match "(?i)password|credential|secret|token|api.?key|密码|口令|密钥") { throw "密码、凭据或密钥输入框禁止自动填写。" }
  $value = $null
  if (!$target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$value) -or $value.Current.IsReadOnly) { throw "此输入框不可写或不支持安全的值设置。" }
  if ($Text.Length -gt 4000) { throw "输入文字超过 4,000 字限制。" }
  $value.SetValue([string]$Text)
  $after = $null
  $verified = $target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$after) -and $after.Current.Value -ceq [string]$Text
  if (!$verified) { throw "输入后无法核实控件状态；请先检查窗口，不要盲目重试。" }
  @{ ok = $true; action = "text-set"; verified = $true; characterCount = ([string]$Text).Length; controlType = $type; target = if ($controlName) { $current.Name } else { $current.AutomationId } } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
$controls = @()
foreach ($element in $descendants) {
  $item = Get-ElementSummary $element
  if ($item -and !$item.offscreen -and ($item.name -or $item.automationId)) { $controls += $item }
  if ($controls.Count -ge 100) { break }
}
@{ ok = $true; window = $requestedTitle; controls = $controls; truncated = $controls.Count -ge 100 } | ConvertTo-Json -Depth 7 -Compress
