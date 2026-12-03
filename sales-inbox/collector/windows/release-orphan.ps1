param(
    [Parameter(Mandatory)][string]$ArchivePath,
    [Parameter(Mandatory, ParameterSetName='Port')][ValidateRange(1,65535)][int]$Port,
    [Parameter(Mandatory, ParameterSetName='Process')][int]$OrphanProcessId
)
$ErrorActionPreference = 'Stop'

function Get-ListenerId {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen)
    if ($listeners.Count -eq 1) { return $listeners[0].OwningProcess }
}

$listenerId = if ($Port) { Get-ListenerId } else { $OrphanProcessId }
if (!$listenerId -or [IO.Path]::GetFileName($ArchivePath) -ine 'WeComArchive.exe') { return }
$process = Get-Process -Id $listenerId
try {
    # Hold a handle across the identity checks and termination to prevent PID reuse.
    $null = $process.Handle
    if ($process.Path -ine [IO.Path]::GetFullPath($ArchivePath)) { return }
    $info = Get-CimInstance Win32_Process -Filter "ProcessId = $listenerId"
    $owner = Invoke-CimMethod -InputObject $info -MethodName GetOwnerSid
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return }
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($info.ParentProcessId)"
    if ($parent -and $parent.CreationDate -le $info.CreationDate) { return }

    $listeners = @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq $listenerId)
    if ($listeners.Count -gt 0) {
        if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { return }
        if ($Port -and $Port -ne $listeners[0].LocalPort) { return }
        $Port = $listeners[0].LocalPort
        # Require a connected socket. Even one response byte means this process is live.
        $client = New-Object Net.Sockets.TcpClient
        try {
            if (!$client.ConnectAsync('127.0.0.1', $Port).Wait(1000)) { return }
            $stream = $client.GetStream()
            $stream.ReadTimeout = 2000
            $request = [Text.Encoding]::ASCII.GetBytes("GET /api/v1/health HTTP/1.1`r`nHost: 127.0.0.1:$Port`r`nConnection: close`r`n`r`n")
            $stream.Write($request, 0, $request.Length)
            try { if ($stream.ReadByte() -ge 0) { return } }
            catch [IO.IOException] {
                if ($_.Exception.GetBaseException().SocketErrorCode -ne [Net.Sockets.SocketError]::TimedOut) { return }
            }
        } finally { $client.Close() }
        if ((Get-ListenerId) -ne $listenerId) { return }
    } elseif ($Port -or @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq $listenerId).Count) { return }

    if (!$process.HasExited) {
        $process.Kill()
        if ($process.WaitForExit(1500)) { Write-Output 'released' }
    }
} finally { $process.Dispose() }
