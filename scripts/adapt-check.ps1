# 多屏幕尺寸体检：切 wm size/density -> 重启 App -> 截图 + DOM 指标
# 用法: powershell -File scripts\adapt-check.ps1 [-Only landscape]
param([string]$Only = "")

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { Join-Path $env:LOCALAPPDATA "Android\Sdk" }
$adb = Join-Path $sdk "platform-tools\adb.exe"
$shots = Join-Path $root "docs\android\screenshots"
New-Item -ItemType Directory -Force -Path $shots | Out-Null
$pkg = "com.guantou.mcsim"

$cases = @(
    @{ name = 'landscape';       size = '2400x1080'; density = '420' },
    @{ name = 'small';           size = '720x1280';  density = '320' },
    @{ name = 'dense';           size = '1080x2400'; density = '560' },
    @{ name = 'tablet';          size = '2560x1600'; density = '320' },
    @{ name = 'tablet-portrait'; size = '1600x2560'; density = '320' },
    @{ name = 'normal';          size = '1080x2400'; density = '420' }
)

foreach ($c in $cases) {
    if ($Only -and $c.name -ne $Only) { continue }
    & $adb shell wm size $c.size 2>&1 | Out-Null
    & $adb shell wm density $c.density 2>&1 | Out-Null
    Start-Sleep -Seconds 2
    & $adb shell am force-stop $pkg 2>&1 | Out-Null
    & $adb shell am start -n "$pkg/.MainActivity" 2>&1 | Out-Null
    Start-Sleep -Seconds 8
    $appPid = (& $adb shell pidof $pkg 2>&1).Trim()
    if (-not $appPid) { Write-Host "$($c.name): app not running"; continue }
    & $adb forward tcp:9222 ("localabstract:webview_devtools_remote_" + $appPid) 2>&1 | Out-Null
    & $adb shell screencap -p /sdcard/shot.png 2>&1 | Out-Null
    & $adb pull /sdcard/shot.png (Join-Path $shots ("adapt-" + $c.name + ".png")) 2>&1 | Out-Null
    Write-Host ("=== " + $c.name + "  " + $c.size + " @" + $c.density + " ===")
    Push-Location $root
    node scripts/adapt-metrics.mjs 2>&1
    Pop-Location
}

& $adb shell wm size reset 2>&1 | Out-Null
& $adb shell wm density reset 2>&1 | Out-Null
