param([Parameter(Mandatory=$true)][string]$Artifact)
$ErrorActionPreference = 'Stop'
$artifactPath = (Resolve-Path -LiteralPath $Artifact).Path
$certificatePath = (Resolve-Path -LiteralPath $env:CLICKVIDEO_SIGN_CERTIFICATE).Path
$signTool = Get-Command signtool.exe -ErrorAction SilentlyContinue
if ($signTool) { $signToolPath = $signTool.Source } else {
  $sdkRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $signToolPath = Get-ChildItem -LiteralPath $sdkRoot -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1
}
if (!$signToolPath) { throw 'Windows SDK SignTool is required for certificate signing.' }
& $signToolPath sign /fd SHA256 /tr https://timestamp.digicert.com /td SHA256 /f $certificatePath /p $env:CLICKVIDEO_SIGN_PASSWORD $artifactPath
if ($LASTEXITCODE -ne 0) { throw 'Windows certificate signing failed.' }
& $signToolPath verify /pa $artifactPath
if ($LASTEXITCODE -ne 0) { throw 'Windows signature verification failed.' }
