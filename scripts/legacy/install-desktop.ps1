param([string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Nitra'))
$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$targetExe = Join-Path $InstallDir 'Nitra.exe'
$dataDirectory = Join-Path $env:LOCALAPPDATA 'nitra-data'
if (Test-Path -LiteralPath $targetExe) {
    if (Test-Path -LiteralPath (Join-Path $dataDirectory 'service.json')) {
        $stopProcess = Start-Process -FilePath $targetExe -ArgumentList '--stop' -WindowStyle Hidden -Wait -PassThru
        if ($stopProcess.ExitCode -ne 0) { throw '后台尚未退出。请完成正在执行的 Git 操作，然后重试安装。' }
    }
}
New-Item -ItemType Directory -Path (Join-Path $InstallDir 'agents') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $sourceRoot 'Nitra.exe') -Destination $targetExe -Force
Copy-Item -LiteralPath (Join-Path $sourceRoot 'agents\nitra-linux-amd64') -Destination (Join-Path $InstallDir 'agents\nitra-linux-amd64') -Force
$programs = [Environment]::GetFolderPath('Programs')
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $programs 'Nitra.lnk'))
$shortcut.TargetPath = $targetExe
$shortcut.WorkingDirectory = $InstallDir
$shortcut.IconLocation = "$targetExe,0"
$shortcut.Save()
Write-Host "已安装到 $InstallDir。可从开始菜单打开 Nitra。"
Write-Host 'Windows 本机项目不需要 WSL。桌面窗口需要 Microsoft Edge WebView2 Runtime。'
