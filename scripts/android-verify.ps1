# 把 APK 装到模拟器并抓截图 / logcat（本机验证用）
# 用法: powershell -File scripts\android-verify.ps1 [-Apk <path>] [-Shot <name>] [-Clear]
param(
    [string]$Apk = "",
    [string]$Shot = "shot",
    [switch]$Clear
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA "Android\Sdk" }
$adb = Join-Path $sdk "platform-tools\adb.exe"
$pkg = "com.guantou.mcsim"
$shots = Join-Path $root "docs\android\screenshots"
New-Item -ItemType Directory -Force -Path $shots | Out-Null

if (-not $Apk) {
    $found = Get-ChildItem (Join-Path $root "build\android") -Filter *.apk -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $found) { throw "no apk in build\android" }
    $Apk = $found.FullName
}
Write-Host "APK: $Apk"
if (-not (Test-Path $Apk)) { throw "APK not found: $Apk" }

if ($Clear) {
    & $adb uninstall $pkg 2>&1 | Out-Null
    & $adb logcat -c
}

& $adb install -r -t $Apk 2>&1 | ForEach-Object { $_ }
& $adb shell am start -n "$pkg/.MainActivity" -W 2>&1 | ForEach-Object { $_ }
Start-Sleep -Seconds 8

$png = Join-Path $shots "$Shot.png"
& $adb shell screencap -p /sdcard/shot.png 2>&1 | Out-Null
& $adb pull /sdcard/shot.png $png 2>&1 | Out-Null
Write-Host "shot: $png ($((Get-Item $png).Length) bytes)"

Write-Host "--- recent app log ---"
& $adb logcat -d -t 400 2>&1 | Select-String -Pattern "mcsim|MCSim|chromium|AndroidRuntime|FATAL|console" | Select-Object -Last 40
