param([switch]$LibraryOnly)
# Binary stdout is reserved for one length-prefixed response per request.
# Define the Win32 imports in RAM. Windows PowerShell's C# source compiler uses temporary files.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('PulseInterop'), 'Run')
$type = $assembly.DefineDynamicModule('Native').DefineType('PulseNative', 'Public')
$ptr = [IntPtr]
$rectRef = [Drawing.Rectangle].MakeByRefType()
function Import-Native($name, $returnType, [type[]]$parameters, $dll = 'user32.dll') {
    $method = $type.DefinePInvokeMethod($name, $dll, 'Public,Static,PinvokeImpl', 'Standard',
        $returnType, $parameters, 'Winapi', 'Unicode')
    $method.SetImplementationFlags([Reflection.MethodImplAttributes]::PreserveSig)
}
Import-Native GetForegroundWindow $ptr @()
Import-Native GetWindowTextW ([int]) @($ptr,[Text.StringBuilder],[int])
Import-Native GetWindowThreadProcessId ([uint32]) @($ptr,[uint32].MakeByRefType())
Import-Native GetLastInputInfo ([bool]) @([int64].MakeByRefType())
Import-Native GetWindowRect ([bool]) @($ptr,$rectRef)
Import-Native MonitorFromWindow $ptr @($ptr,[uint32])
Import-Native GetWindow $ptr @($ptr,[uint32])
Import-Native IsWindowVisible ([bool]) @($ptr)
Import-Native IsIconic ([bool]) @($ptr)
Import-Native GetSystemMetrics ([int]) @([int])
Import-Native OpenInputDesktop $ptr @([uint32],[bool],[uint32])
Import-Native GetUserObjectInformationW ([bool]) @($ptr,[int],[Text.StringBuilder],[uint32],[uint32].MakeByRefType())
Import-Native CloseDesktop ([bool]) @($ptr)
Import-Native PrintWindow ([bool]) @($ptr,$ptr,[uint32])
Import-Native GetShellWindow $ptr @()
Import-Native GetDesktopWindow $ptr @()
Import-Native GetClassNameW ([int]) @($ptr,[Text.StringBuilder],[int])
Import-Native SetProcessDPIAware ([bool]) @()
$native = $type.CreateType()
[void]$native::SetProcessDPIAware()
$output = [Console]::OpenStandardOutput()

function Test-Interactive {
    if (![Environment]::UserInteractive -or $native::GetSystemMetrics(0x1000)) { return $false }
    $desktop = $native::OpenInputDesktop(0, $false, 1)
    if (!$desktop.ToInt64()) { return $false }
    try {
        $name = [Text.StringBuilder]::new(128)
        [uint32]$size = 0
        return $native::GetUserObjectInformationW($desktop, 2, $name, 256, [ref]$size) -and $name.ToString() -eq 'Default'
    } finally { [void]$native::CloseDesktop($desktop) }
}

function Get-Bounds($handle) {
    $rect = [Drawing.Rectangle]::Empty
    if (!$native::GetWindowRect($handle, [ref]$rect)) { throw 'Window unavailable' }
    return [Drawing.Rectangle]::FromLTRB($rect.X, $rect.Y, $rect.Width, $rect.Height)
}

function Get-Snapshot {
    if (!(Test-Interactive)) { throw 'Session unavailable' }
    $handle = $native::GetForegroundWindow()
    if (!$handle.ToInt64() -or !$native::IsWindowVisible($handle) -or $native::IsIconic($handle) -or
        $handle -eq $native::GetDesktopWindow() -or $handle -eq $native::GetShellWindow()) { throw 'No window' }
    $class = [Text.StringBuilder]::new(256)
    if (!$native::GetClassNameW($handle,$class,256) -or $class.ToString() -in @('WorkerW','Progman','Shell_TrayWnd')) { throw 'Shell' }
    [uint32]$owner = 0
    if (!$native::GetWindowThreadProcessId($handle, [ref]$owner)) { throw 'No owner' }
    $proc = [Diagnostics.Process]::GetProcessById($owner)
    try { $app = $proc.ProcessName } finally { $proc.Dispose() }
    $title = [Text.StringBuilder]::new(4096)
    $length = $native::GetWindowTextW($handle,$title,4096)
    if (!$length -or $length -ge 4095) { throw 'Unknown title' }
    [int64]$inputInfo = 8
    if (!$native::GetLastInputInfo([ref]$inputInfo)) { throw 'Unknown idle state' }
    $idleMs = (([int64][Environment]::TickCount - ($inputInfo -shr 32)) -band 0xffffffffL)
    $monitor = $native::MonitorFromWindow($handle, 0)
    if (!$monitor.ToInt64()) { throw 'No monitor' }
    $screen = [Windows.Forms.Screen]::FromHandle($handle)
    $bounds = Get-Bounds $handle
    $displays = @(foreach ($s in [Windows.Forms.Screen]::AllScreens) {
        # Screen.AllScreens enumerates EnumDisplayMonitors; DISPLAY numbers survive enumeration-order changes.
        if ($s.DeviceName -match 'DISPLAY(\d+)$') {
            @{ id = 'display-' + $Matches[1]; width = $s.Bounds.Width; height = $s.Bounds.Height; primary = $s.Primary }
        }
    })
    if ($screen.DeviceName -notmatch 'DISPLAY(\d+)$') { throw 'Unknown monitor' }
    return @{ handle = $handle.ToInt64(); owner = $owner; appId = $app; windowTitle = $title.ToString()
        displayId = 'display-' + $Matches[1]; idleSec = $idleMs / 1000; displays = $displays
        bounds = $bounds; monitorBounds = $screen.Bounds }
}

function Assert-CaptureTarget($expected, $threshold) {
    $s = Get-Snapshot
    foreach ($key in @('handle','owner','appId','windowTitle','displayId','bounds','monitorBounds')) {
        if ($s[$key] -cne $expected[$key]) { throw 'Window changed' }
    }
    $bounds = $s.bounds
    if ($s.idleSec -ge $threshold -or !$s.monitorBounds.Contains($bounds) -or $bounds.Width -lt 1 -or
        $bounds.Height -lt 1 -or [long]$bounds.Width * $bounds.Height -gt 16777216) { throw 'Clipped or idle' }
    $above = [IntPtr]::new($s.handle)
    for ($i = 0; $i -lt 512; $i++) {
        $above = $native::GetWindow($above, 3) # GW_HWNDPREV
        if (!$above.ToInt64()) { return }
        if ($native::IsWindowVisible($above) -and !$native::IsIconic($above) -and $bounds.IntersectsWith((Get-Bounds $above))) {
            throw 'Window overlapped'
        }
    }
    throw 'Unknown z-order'
}

function New-Surface([int]$w, [int]$h) {
    $pixels = [byte[]]::new($w * $h * 4)
    $pin = [Runtime.InteropServices.GCHandle]::Alloc($pixels, 'Pinned')
    try {
        $bitmap = [Drawing.Bitmap]::new($w,$h,$w * 4,[Drawing.Imaging.PixelFormat]::Format32bppRgb,$pin.AddrOfPinnedObject())
        return @{ pixels = $pixels; pin = $pin; bitmap = $bitmap }
    } catch { $pin.Free(); throw }
}
function Close-Surface($surface) {
    if ($surface) {
        try { $surface.bitmap.Dispose() }
        finally { [Array]::Clear($surface.pixels,0,$surface.pixels.Length); $surface.pin.Free() }
    }
}
function Resize-Surface($from, $to) {
    $g = [Drawing.Graphics]::FromImage($to.bitmap)
    try { $g.DrawImage($from.bitmap, 0, 0, $to.bitmap.Width, $to.bitmap.Height) } finally { $g.Dispose() }
}
function Write-Capture($expected, $threshold) {
    Assert-CaptureTarget $expected $threshold
    $raw = $small = $thumb = $stream = $jpeg = $null
    $gray = [byte[]]::new(72)
    try {
        $b = $expected.bounds
        $raw = New-Surface $b.Width $b.Height
        $g = [Drawing.Graphics]::FromImage($raw.bitmap)
        try {
            $dc = $g.GetHdc()
            try {
                # Ask only this HWND to paint. Never use a desktop DC or CopyFromScreen.
                if (!$native::PrintWindow([IntPtr]::new($expected.handle), $dc, 2)) { throw 'Unsupported window' }
            } finally { $g.ReleaseHdc($dc) }
        } finally { $g.Dispose() }
        Assert-CaptureTarget $expected $threshold
        $scale = [Math]::Min([double]1, 1280.0 / [Math]::Max($b.Width,$b.Height))
        # A fixed backing array avoids leaving a prior copy behind when MemoryStream grows.
        $jpeg = [byte[]]::new(8MB)
        $stream = [IO.MemoryStream]::new($jpeg,0,$jpeg.Length,$true,$true)
        do {
            Close-Surface $small
            $small = $null
            $small = New-Surface ([Math]::Max(1,[int]($b.Width*$scale))) ([Math]::Max(1,[int]($b.Height*$scale)))
            Resize-Surface $raw $small
            $stream.SetLength(0)
            $small.bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
            $scale *= 0.75
        } while ($stream.Length -gt 250KB)
        $thumb = New-Surface 9 8
        Resize-Surface $small $thumb
        for ($i = 0; $i -lt 72; $i++) {
            $p = 4 * $i
            $gray[$i] = (29*$thumb.pixels[$p] + 150*$thumb.pixels[$p+1] + 77*$thumb.pixels[$p+2]) -shr 8
        }
        Assert-CaptureTarget $expected $threshold
        $output.Write([BitConverter]::GetBytes([int](80 + $stream.Length)),0,4)
        $output.Write([BitConverter]::GetBytes([int]$small.bitmap.Width),0,4)
        $output.Write([BitConverter]::GetBytes([int]$small.bitmap.Height),0,4)
        $output.Write($gray,0,72)
        $output.Write($jpeg,0,$stream.Length)
    } finally {
        if ($jpeg) { [Array]::Clear($jpeg,0,$jpeg.Length) }
        if ($stream) { $stream.Dispose() }
        [Array]::Clear($gray,0,72)
        Close-Surface $thumb
        Close-Surface $small
        Close-Surface $raw
    }
}

if ($LibraryOnly) { return }
$last = $null
while ($null -ne ($command = [Console]::ReadLine())) {
    try {
        if ($command -eq 'sample') {
            $last = $null
            $s = Get-Snapshot
            $s.ticket = [Guid]::NewGuid().ToString()
            $metadata = @{ appId=$s.appId; displayId=$s.displayId; windowTitle=$s.windowTitle; idleSec=$s.idleSec
                ticket=$s.ticket; displays=$s.displays }
            $bytes = [Text.Encoding]::UTF8.GetBytes(($metadata | ConvertTo-Json -Depth 4 -Compress))
            $output.Write([BitConverter]::GetBytes([int]$bytes.Length),0,4)
            $output.Write($bytes,0,$bytes.Length)
            $last = $s
        } elseif ($command -match '^capture ([a-f0-9-]{36}) ([0-9]+)$' -and $last -and $Matches[1] -eq $last.ticket) {
            Write-Capture $last ([long]$Matches[2])
            $last = $null
        } else { throw 'Unknown request' }
    } catch { $last = $null; $output.Write([byte[]]::new(4),0,4) }
    $output.Flush()
}
