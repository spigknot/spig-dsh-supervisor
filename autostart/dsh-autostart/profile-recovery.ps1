# Pinned to the Web profile selected by dsh-navegador.mjs. Dot-source only.
$script:MaxProfilePatchBytes = 2MB

function Get-ProfileRecoveryPaths([string]$HomeDir, [string]$DataDir) {
  $profiles = Join-Path $HomeDir 'profiles'
  $profileDir = Join-Path $profiles 'web'
  $backup = Join-Path $DataDir 'backup'
  $vault = Join-Path $backup 'profile-web'
  return @{
    directories = @($profileDir, $vault)
    patch = Join-Path $profileDir 'cordis.patch.yml'
    writer = Join-Path $profileDir 'package.json.lock'
    current = Join-Path $vault 'latest.json'
    previous = Join-Path $vault 'previous.json'
    receipt = Join-Path $vault 'last-restore.json'
  }
}

function Get-RecoveryItem([string]$Path) {
  try { Get-Item -LiteralPath $Path -Force -ErrorAction Stop }
  catch [System.Management.Automation.ItemNotFoundException] { return $null }
}

function Test-ProfileRecoveryPaths($Paths) {
  $seen = @{}
  foreach ($leaf in $Paths.directories) {
    $dir = [IO.DirectoryInfo]::new($leaf)
    while ($dir -and -not $seen.ContainsKey($dir.FullName)) {
      $seen[$dir.FullName] = $true
      $item = Get-RecoveryItem $dir.FullName
      if ($item -and (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) { return $false }
      $dir = $dir.Parent
    }
  }
  return $true
}

function Get-RecoveryHash([byte[]]$Bytes) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Read-BoundedRecoveryFile([string]$Path, [int]$Limit) {
  $item = Get-RecoveryItem $Path
  if (-not $item) { return @{ state = 'missing' } }
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return @{ state = 'unsafe-path' } }
  $file = [IO.File]::Open($Path, 'Open', 'Read', ([IO.FileShare]'Read, Delete'))
  try {
    $length = $file.Length
    if ($length -gt $Limit) { return @{ state = 'too-large' } }
    $bytes = [byte[]]::new($length)
    for ($n = 0; $n -lt $bytes.Length;) {
      $read = $file.Read($bytes, $n, $bytes.Length - $n)
      if ($read -le 0) { return @{ state = 'unreadable' } }
      $n += $read
    }
    return @{ state = 'present'; bytes = $bytes }
  } finally { $file.Dispose() }
}

function Get-ProfilePatchSample($Paths) {
  try {
    if (-not (Test-ProfileRecoveryPaths $Paths)) { return @{ state = 'unsafe-path' } }
    $sample = Read-BoundedRecoveryFile $Paths.patch $script:MaxProfilePatchBytes
    if ($sample.state -ne 'present') { return $sample }
    if ($sample.bytes.Length -eq 0) { $sample.state = 'empty' }
    $firstNull = [Array]::IndexOf($sample.bytes, [byte]0)
    if ($firstNull -ge 0) {
      $allNull = $firstNull -eq 0 -and [Text.Encoding]::ASCII.GetString($sample.bytes).Trim([char]0).Length -eq 0
      $sample.state = if ($allNull) { 'zero-filled' } else { 'contains-nul' }
    }
    $sample.hash = Get-RecoveryHash $sample.bytes
    return $sample
  } catch { return @{ state = 'unreadable' } }
}

function Get-ProfileCheckpoint($Paths, [string]$Path) {
  # The checksum protects against torn/zeroed snapshots, not an untrusted writer.
  try {
    if (-not (Test-ProfileRecoveryPaths $Paths)) { return $null }
    $raw = Read-BoundedRecoveryFile $Path (2 * $script:MaxProfilePatchBytes)
    if ($raw.state -ne 'present') { return $null }
    $doc = [Text.Encoding]::UTF8.GetString($raw.bytes) | ConvertFrom-Json
    if ($doc.version -ne 1 -or $doc.profile -cne 'web' -or $doc.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
        $doc.source -cnotin @('verified-boot', 'successful-reload') -or -not $doc.capturedAt) { return $null }
    $bytes = [Convert]::FromBase64String($doc.contentBase64)
    if ($bytes.Length -eq 0 -or $bytes.Length -gt $script:MaxProfilePatchBytes -or
        [Array]::IndexOf($bytes, [byte]0) -ge 0 -or (Get-RecoveryHash $bytes) -cne $doc.sha256) { return $null }
    return @{ hash = [string]$doc.sha256; at = $doc.capturedAt; source = $doc.source; bytes = $bytes; raw = $raw.bytes }
  } catch { return $null }
}

function New-RecoveryTemp([string]$Target, [byte[]]$Bytes) {
  $temp = "$Target.$([Guid]::NewGuid().ToString('N')).tmp"
  $file = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
  try {
    try { $file.Write($Bytes, 0, $Bytes.Length); $file.Flush($true) }
    finally { $file.Dispose() }
    return $temp
  } catch { [IO.File]::Delete($temp); throw }
}

function Write-RecoveryRecord([string]$Path, $Record, [string]$PreviousPath = '') {
  $item = Get-RecoveryItem $Path
  if ($item -and ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) { throw 'unsafe-recovery-record' }
  if ($PreviousPath) {
    $prior = Get-RecoveryItem $PreviousPath
    if ($prior -and ($prior.PSIsContainer -or ($prior.Attributes -band [IO.FileAttributes]::ReparsePoint))) { throw 'unsafe-recovery-record' }
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($Record | ConvertTo-Json -Depth 4 -Compress) + "`n")
  $temp = New-RecoveryTemp $Path $bytes
  try {
    if (-not $item) { [IO.File]::Move($temp, $Path) }
    elseif ($PreviousPath) { [IO.File]::Replace($temp, $Path, $PreviousPath) }
    else { [IO.File]::Replace($temp, $Path, [NullString]::Value) }
  } finally { [IO.File]::Delete($temp) }
}

function Open-NewRecoveryLock([string]$Path) {
  try {
    $file = [IO.FileStream]::new($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, ([IO.FileShare]'Read, Delete'), 4096, [IO.FileOptions]::DeleteOnClose)
  } catch [IO.IOException] { return $null }
  try {
    $record = [Text.Encoding]::ASCII.GetBytes("$PID`n")
    $file.Write($record, 0, $record.Length)
    $file.Flush()
    return $file
  } catch { $file.Dispose(); throw }
}

function Test-RecoveryProcessExited([int]$ProcessId) {
  try { [Diagnostics.Process]::GetProcessById($ProcessId).Dispose(); return $false }
  catch [ArgumentException] { return $true }
}

function Open-ProfileWriterLock($Paths) {
  # Follow dsh-atomic-write's profile writer protocol (DSH 0.2.2): an
  # exclusive PID record and, for a dead holder only, a hash-named claim.
  # Unreadable locks/claims, live or reused PIDs, and malformatted records
  # fail closed. Delete-on-close releases only handles acquired by us.
  $file = Open-NewRecoveryLock $Paths.writer
  if ($file) { return $file }
  try { $read = Read-BoundedRecoveryFile $Paths.writer 32 } catch [IO.IOException] { return $null }
  if ($read.state -ne 'present') { return $null }
  $record = [Text.Encoding]::ASCII.GetString($read.bytes)
  $owner = 0
  if ($record -cnotmatch '\A([1-9][0-9]*)\n\z' -or -not [int]::TryParse($Matches[1], [ref]$owner) -or
      -not (Test-RecoveryProcessExited $owner)) { return $null }
  $hash = Get-RecoveryHash $read.bytes
  $claim = Open-NewRecoveryLock ($Paths.writer + '.takeover-' + $hash.Substring(0, 16))
  if (-not $claim) { return $null }
  try {
    $again = Read-BoundedRecoveryFile $Paths.writer 32
    if ($again.state -ne 'present' -or (Get-RecoveryHash $again.bytes) -cne $hash -or
        -not (Test-RecoveryProcessExited $owner)) { return $null }
    [IO.File]::Delete($Paths.writer)
    return (Open-NewRecoveryLock $Paths.writer)
  } finally { $claim.Dispose() }
}

function Save-ProfileCheckpoint($Paths, [string]$ExpectedHash, [ValidateSet('verified-boot', 'successful-reload')][string]$Source) {
  if ($ExpectedHash -cnotmatch '^[a-f0-9]{64}$') { return 'not-sampled' }
  $guard = $null
  try {
    if (-not (Test-ProfileRecoveryPaths $Paths)) { return 'unsafe-path' }
    $guard = Open-ProfileWriterLock $Paths
    if (-not $guard) { return 'writer-busy' }
    $sample = Get-ProfilePatchSample $Paths
    if ($sample.state -ne 'present' -or $sample.hash -cne $ExpectedHash) { return 'changed' }
    $latest = Get-ProfileCheckpoint $Paths $Paths.current
    $result = 'unchanged'
    if (-not $latest -or $latest.hash -cne $ExpectedHash) {
      [IO.Directory]::CreateDirectory((Split-Path -Parent $Paths.current)) | Out-Null
      $previous = if ($latest) { $Paths.previous } else { '' }
      Write-RecoveryRecord $Paths.current ([ordered]@{
        version = 1; profile = 'web'; source = $Source; capturedAt = [DateTime]::UtcNow.ToString('o');
        sha256 = $sample.hash; contentBase64 = [Convert]::ToBase64String($sample.bytes)
      }) $previous
      $result = 'saved'
    }
    if ($Source -eq 'verified-boot') {
      $receipt = Get-ProfileRestoreReceipt $Paths
      if ($receipt.state -eq 'awaiting-boot') {
        # Rearm only after a proved boot (including a manual repair), and
        # keep the same lock from checkpoint validation through confirmation.
        $receipt.state = 'verified'
        Write-RecoveryRecord $Paths.receipt $receipt
      }
    }
    return $result
  } catch { return 'checkpoint-write-failed' }
  finally { if ($guard) { $guard.Dispose() } }
}

function Get-ProfileRestoreReceipt($Paths) {
  try {
    if (-not (Test-ProfileRecoveryPaths $Paths)) { return @{ state = 'unreadable-receipt' } }
    $raw = Read-BoundedRecoveryFile $Paths.receipt 8192
    if ($raw.state -eq 'missing') { return $null }
    if ($raw.state -ne 'present') { return @{ state = 'unreadable-receipt' } }
    $doc = [Text.Encoding]::UTF8.GetString($raw.bytes) | ConvertFrom-Json
    if ($doc.version -ne 1 -or $doc.state -cnotin @('awaiting-boot', 'verified') -or
        $doc.displaced -cnotmatch '^cordis\.patch\.yml\.corrupt-supervisor-[a-f0-9]{32}$' -or
        $doc.restoredHash -cnotmatch '^[a-f0-9]{64}$' -or -not $doc.at) { return @{ state = 'unreadable-receipt' } }
    return @{ version=1; state=$doc.state; at=$doc.at; displaced=$doc.displaced; restoredHash=$doc.restoredHash }
  } catch { return @{ state = 'unreadable-receipt' } }
}

function Restore-ZeroedProfilePatch($Paths, [string]$ExpectedHash, [scriptblock]$CanRestore) {
  $guard = $null
  $temp = $null
  try {
    if (-not (Test-ProfileRecoveryPaths $Paths) -or -not (& $CanRestore)) { return 'not-safe-to-repair' }
    $guard = Open-ProfileWriterLock $Paths
    if (-not $guard) { return 'writer-busy' }
    $sample = Get-ProfilePatchSample $Paths
    if ($sample.state -ne 'zero-filled' -or $sample.hash -cne $ExpectedHash) { return 'changed' }
    $receipt = Get-ProfileRestoreReceipt $Paths
    if ($receipt -and $receipt.state -ne 'verified') { return 'manual-required' }
    $saved = Get-ProfileCheckpoint $Paths $Paths.current
    if (-not $saved) { $saved = Get-ProfileCheckpoint $Paths $Paths.previous }
    if (-not $saved) { return 'no-verified-checkpoint' }
    $temp = New-RecoveryTemp $Paths.patch $saved.bytes
    $displaced = "cordis.patch.yml.corrupt-supervisor-$([Guid]::NewGuid().ToString('N'))"
    # Write intent before replacing anything. If interrupted, don't retry a
    # replacement blindly; confirm a healthy boot or require inspection.
    if (-not (& $CanRestore)) { return 'not-safe-to-repair' }
    Write-RecoveryRecord $Paths.receipt ([ordered]@{
      version = 1; state = 'awaiting-boot'; at = [DateTime]::UtcNow.ToString('o');
      displaced = $displaced; restoredHash = $saved.hash
    })
    $now = Get-ProfilePatchSample $Paths
    if ($now.state -ne 'zero-filled' -or $now.hash -cne $ExpectedHash) { return 'changed' }
    [IO.File]::Replace($temp, $Paths.patch, (Join-Path (Split-Path -Parent $Paths.patch) $displaced))
    return 'restored-awaiting-boot'
  } catch { return 'restore-write-failed' }
  finally {
    if ($temp) { try { [IO.File]::Delete($temp) } catch {} }
    if ($guard) { $guard.Dispose() }
  }
}

function Get-ProfileRecoveryStatus($Paths) {
  $sample = Get-ProfilePatchSample $Paths
  $saved = Get-ProfileCheckpoint $Paths $Paths.current
  if (-not $saved) { $saved = Get-ProfileCheckpoint $Paths $Paths.previous }
  $receipt = Get-ProfileRestoreReceipt $Paths
  return [ordered]@{
    patchState = $sample.state
    checkpoint = if ($saved) { [ordered]@{ capturedAt = $saved.at; source = $saved.source } } else { $null }
    lastRestore = if ($receipt) { [ordered]@{ state=$receipt.state; at=$receipt.at; displaced=$receipt.displaced } } else { $null }
  }
}
