<#
.SYNOPSIS
    Builds the installable Android APK of MC Command Simulator.

.DESCRIPTION
    One command does the whole job:

      1. builds the web UI for WebView           `npm.cmd run build:android`  ->  dist-android/
         (skipped with a warning when the npm script does not exist yet)
      2. copies `dist-android/` into `app/src/main/assets/www/`
      3. (re)generates the launcher icons from `design/icon/icon-256.png`
      4. runs Gradle (`assembleDebug`) and copies the APK to `build/android/`
      5. checks the APK with `aapt2` (badging + the bundled web assets)

    Everything is written to `build/android/`:
      MC命令模拟器-0.4.0-android.apk   the installable APK (debug-signed)
      build.log                        the full Gradle log

.PARAMETER SkipWeb
    Do not run the npm web build; bundle whatever is in `dist-android/` (or the
    already copied `assets/www/`) as it is.

.PARAMETER Release
    Run `assembleRelease` instead of `assembleDebug`. The release variant is also
    signed with the project's debug key (see app/build.gradle).

.PARAMETER Clean
    Delete the previous Gradle output before building, to prove a clean-state build.

.PARAMETER SdkPath
    Android SDK root. Defaults to ANDROID_HOME / ANDROID_SDK_ROOT / the local SDK.

.PARAMETER JavaHome
    JDK 21 used for the build. Defaults to JAVA_HOME / `C:\Program Files\Java\jdk-21.0.9`.

.PARAMETER GradleExe
    gradle.bat to use. Defaults to the local Gradle 8.13, then the wrapper, then PATH.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/android-build.ps1

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts/android-build.ps1 -Clean -SkipWeb
#>
[CmdletBinding()]
param(
    [switch]$SkipWeb,
    [switch]$Release,
    [switch]$Clean,
    [string]$SdkPath = '',
    [string]$JavaHome = '',
    [string]$GradleExe = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$RepoRoot = Split-Path -Parent $PSScriptRoot
$AndroidDir = $RepoRoot
$AppDir = Join-Path $AndroidDir 'app'
$AssetsWww = Join-Path $AppDir 'src\main\assets\www'
$WebDist = Join-Path $RepoRoot 'dist-android'
$OutDir = Join-Path $RepoRoot 'build\android'
$LogFile = Join-Path $OutDir 'build.log'
$VersionName = '0.5.1'
$ApkFileName = "MC命令模拟器-$VersionName-android.apk"

function Write-Step($text) {
    Write-Host ''
    Write-Host "=== $text ===" -ForegroundColor Cyan
}

function Write-Warn($text) {
    Write-Host "WARN  $text" -ForegroundColor Yellow
}

function Write-Ok($text) {
    Write-Host "OK    $text" -ForegroundColor Green
}

function Stop-Build($text) {
    Write-Host "ERROR $text" -ForegroundColor Red
    exit 1
}

<#
    Runs a native command whose stderr must not abort the script (npm and Gradle both write
    progress/warnings to stderr, and $ErrorActionPreference='Stop' would turn those into a
    terminating NativeCommandError). Returns the output lines and the real exit code.
#>
function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [switch]$Quiet
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & $FilePath @Arguments 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    # stderr arrives as ErrorRecord objects; use their message so the log stays readable.
    $output = @(foreach ($line in $raw) {
        if ($line -is [System.Management.Automation.ErrorRecord]) { [string]$line.Exception.Message }
        else { [string]$line }
    })
    if (-not $Quiet) {
        foreach ($line in $output) { Write-Host $line }
    }
    return [pscustomobject]@{ Output = $output; Code = $code }
}

function Resolve-JavaHome {    param([string]$explicit)
    $candidates = @()
    if ($explicit) { $candidates += $explicit }
    if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
    $candidates += 'C:\Program Files\Java\jdk-21.0.9'
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path (Join-Path $candidate 'bin\java.exe'))) {
            return (Resolve-Path $candidate).Path
        }
    }
    Stop-Build 'No JDK 21 found. Pass -JavaHome <path to jdk-21>.'
}

function Resolve-SdkPath {
    param([string]$explicit)
    $candidates = @()
    if ($explicit) { $candidates += $explicit }
    if ($env:ANDROID_HOME) { $candidates += $env:ANDROID_HOME }
    if ($env:ANDROID_SDK_ROOT) { $candidates += $env:ANDROID_SDK_ROOT }
    $candidates += (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path (Join-Path $candidate 'platforms'))) {
            return (Resolve-Path $candidate).Path
        }
    }
    Stop-Build 'No Android SDK found. Install it or pass -SdkPath <path>.'
}

function Resolve-GradleExe {
    param([string]$explicit)
    $candidates = @()
    if ($explicit) { $candidates += $explicit }
    $candidates += (Join-Path $RepoRoot 'tools\gradle-8.13\bin\gradle.bat')
    if ($env:GRADLE_HOME) { $candidates += (Join-Path $env:GRADLE_HOME 'bin\gradle.bat') }
    $candidates += (Join-Path $AndroidDir 'gradlew.bat')
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) { return (Resolve-Path $candidate).Path }
    }
    $onPath = Get-Command 'gradle.bat' -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    Stop-Build ('No Gradle found. Run gradlew.bat (downloads Gradle 8.13) ' +
        'or pass -GradleExe <path to gradle.bat>.')
}

function Get-BuildToolsDir {
    param([string]$sdk)
    $root = Join-Path $sdk 'build-tools'
    if (-not (Test-Path $root)) { return $null }
    $versions = @(Get-ChildItem $root -Directory | Sort-Object { [version]($_.Name) } -Descending)
    foreach ($version in $versions) {
        if (Test-Path (Join-Path $version.FullName 'aapt2.exe')) { return $version.FullName }
    }
    return $null
}

function New-LauncherIcons {
    param([string]$ResDir, [string]$SourcePng)
    if (-not (Test-Path $SourcePng)) {
        Write-Warn "Launcher icon source is missing: $SourcePng"
        return
    }
    try {
        Add-Type -AssemblyName System.Drawing -ErrorAction Stop
    } catch {
        Write-Warn 'System.Drawing is unavailable; keeping the committed launcher icons.'
        return
    }
    $source = [System.Drawing.Image]::FromFile($SourcePng)
    $legacySizes = [ordered]@{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
    $foregroundSizes = [ordered]@{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }
    $inner = @{
        'ic_launcher.png' = 1.0
        'ic_launcher_round.png' = 1.0
        'ic_launcher_foreground.png' = 0.66
    }
    foreach ($density in $legacySizes.Keys) {
        $dir = Join-Path $ResDir "mipmap-$density"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        foreach ($file in @('ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png')) {
            $size = $legacySizes[$density]
            if ($file -eq 'ic_launcher_foreground.png') { $size = $foregroundSizes[$density] }
            $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = [System.Drawing.Graphics]::FromImage($bmp)
            $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
            $graphics.Clear([System.Drawing.Color]::Transparent)
            $innerSize = [int][math]::Round($size * $inner[$file])
            $offset = [int][math]::Floor(($size - $innerSize) / 2)
            $rect = New-Object System.Drawing.Rectangle($offset, $offset, $innerSize, $innerSize)
            $graphics.DrawImage($source, $rect)
            $graphics.Dispose()
            $bmp.Save((Join-Path $dir $file), [System.Drawing.Imaging.ImageFormat]::Png)
            $bmp.Dispose()
        }
    }
    $source.Dispose()
    Write-Ok 'Launcher icons regenerated from design/icon/icon-256.png'
}

function Invoke-WebBuild {
    if ($SkipWeb) {
        Write-Warn 'Web build skipped (-SkipWeb).'
        return
    }
    $packageJson = Join-Path $RepoRoot 'package.json'
    if (-not (Test-Path $packageJson)) {
        Write-Warn 'package.json is missing; skipping the web build.'
        return
    }
    $scripts = (Get-Content $packageJson -Raw | ConvertFrom-Json).scripts
    if (-not ($scripts.PSObject.Properties.Name -contains 'build:android')) {
        Write-Warn 'package.json has no "build:android" script yet; keeping the existing web assets.'
        return
    }
    Write-Host 'Running: npm.cmd run build:android'
    Push-Location $RepoRoot
    try {
        $npm = Invoke-Native -FilePath 'npm.cmd' -Arguments @('run', 'build:android')
    } finally {
        Pop-Location
    }
    if ($npm.Code -ne 0) { Stop-Build "npm.cmd run build:android failed with exit code $($npm.Code)" }
    if (-not (Test-Path (Join-Path $WebDist 'index.html'))) {
        Stop-Build "The web build did not produce dist-android\index.html"
    }
    Write-Ok 'Web UI built into dist-android/'
}

function Update-WebAssets {
    New-Item -ItemType Directory -Force -Path $AssetsWww | Out-Null
    $distIndex = Join-Path $WebDist 'index.html'
    if (Test-Path $distIndex) {
        $copy = Invoke-Native -FilePath 'robocopy' -Arguments @($WebDist, $AssetsWww, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') -Quiet
        if ($copy.Code -ge 8) { Stop-Build "Copying dist-android to assets/www failed (robocopy $($copy.Code))" }
        $count = @(Get-ChildItem $AssetsWww -Recurse -File).Count
        Write-Ok "Bundled $count web files into app/src/main/assets/www/"
        return
    }
    Write-Warn 'dist-android/ is missing: bundling the assets that are already in app/src/main/assets/www/.'
    if (-not (Test-Path (Join-Path $AssetsWww 'index.html'))) {
        Stop-Build 'app/src/main/assets/www/index.html is missing, so the APK would have no UI.'
    }
}

function Write-NewLogLines {
    param([string]$Path, [int]$Printed)
    if (-not (Test-Path $Path)) { return $Printed }
    try {
        $all = @(Get-Content $Path -Encoding UTF8 -ErrorAction Stop)
    } catch {
        return $Printed
    }
    if ($all.Count -le $Printed) { return $Printed }
    for ($i = $Printed; $i -lt $all.Count; $i++) { Write-Host $all[$i] }
    return $all.Count
}

<#
    Runs Gradle through a tiny .cmd wrapper with the output redirected into build.log.

    The redirect matters on Windows: a plain `& gradle ... | something` hangs here because the
    Gradle daemon (or its descendants) inherits the pipe handle and keeps it open long after the
    build finished. With a file redirect and `--no-daemon`, the script returns as soon as the
    build is over.
#>
function Invoke-GradleBuild {
    param([string]$Gradle, [string]$Task)
    $gradleArgs = @(
        '-Dfile.encoding=UTF-8',
        '-Duser.language=en',
        '-Duser.country=US',
        '--project-dir', '.',
        '--console=plain',
        '--warning-mode', 'all',
        '--no-daemon',
        $Task
    )
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $logRelative = 'build\android\build.log'
    $logAbsolute = Join-Path $RepoRoot $logRelative
    $exitRelative = 'build\android\gradle-exit.txt'
    $exitAbsolute = Join-Path $RepoRoot $exitRelative
    if (Test-Path $logAbsolute) { Remove-Item $logAbsolute -Force }
    if (Test-Path $exitAbsolute) { Remove-Item $exitAbsolute -Force }

    # `call` is required: without it cmd.exe replaces the wrapper with gradle.bat and the lines
    # after it (the exit code capture) never run.
    $command = 'call "' + $Gradle + '" ' + ($gradleArgs -join ' ') + ' > "' + $logRelative + '" 2>&1'
    $wrapper = Join-Path $OutDir 'gradle-run.cmd'
    # The wrapper records the real Gradle exit code in a file: the Process.ExitCode of a .cmd
    # started with Start-Process is not reliable in Windows PowerShell.
    $script = "@echo off`r`n" + $command + "`r`nset GRADLE_EXIT=%ERRORLEVEL%`r`n" +
        "echo %GRADLE_EXIT% > `"$exitRelative`"`r`nexit /b %GRADLE_EXIT%`r`n"
    # ASCII only: the wrapper is executed by cmd.exe, whose batch parsing is not UTF-8 aware.
    [System.IO.File]::WriteAllText($wrapper, $script, (New-Object System.Text.ASCIIEncoding))

    Write-Host "Running: $Gradle $($gradleArgs -join ' ')"
    $process = Start-Process -FilePath $wrapper -WorkingDirectory $RepoRoot -NoNewWindow -PassThru
    $printed = 0
    while (-not $process.HasExited) {
        Start-Sleep -Seconds 2
        $printed = Write-NewLogLines -Path $logAbsolute -Printed $printed
    }
    Start-Sleep -Milliseconds 400
    Write-NewLogLines -Path $logAbsolute -Printed $printed | Out-Null

    $code = -1
    if (Test-Path $exitAbsolute) {
        $exitText = (Get-Content $exitAbsolute -Raw).Trim()
        if ($exitText -match '^\d+$') { $code = [int]$exitText }
    }
    $lines = @()
    if (Test-Path $logAbsolute) { $lines = @(Get-Content $logAbsolute -Encoding UTF8) }
    if ($code -ne 0) {
        Write-Host ''
        Write-Host '--- last 40 log lines ---' -ForegroundColor DarkYellow
        $lines | Select-Object -Last 40 | ForEach-Object { Write-Host $_ }
        Stop-Build "Gradle $Task failed with exit code $code (log: $LogFile)"
    }
    return $lines
}

# --------------------------------------------------------------------------- start

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Write-Step 'Toolchain'
$JavaHome = Resolve-JavaHome $JavaHome
$SdkPath = Resolve-SdkPath $SdkPath
$env:JAVA_HOME = $JavaHome
$env:ANDROID_HOME = $SdkPath
$env:ANDROID_SDK_ROOT = $SdkPath
$env:PATH = (Join-Path $JavaHome 'bin') + ';' + (Join-Path $SdkPath 'platform-tools') + ';' + $env:PATH
$Gradle = Resolve-GradleExe $GradleExe
Write-Ok "JAVA_HOME   = $JavaHome"
Write-Ok "ANDROID_HOME= $SdkPath"
Write-Ok "Gradle      = $Gradle"

$localProperties = Join-Path $AndroidDir 'local.properties'
$sdkForProperties = $SdkPath.Replace('\', '/')
[System.IO.File]::WriteAllText($localProperties, "sdk.dir=$sdkForProperties`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Ok "Wrote local.properties"

$platform = Join-Path $SdkPath 'platforms\android-36'
if (-not (Test-Path $platform)) {
    Write-Warn 'platforms/android-36 is missing; Gradle may try to download it.'
}

if ($Clean) {
    Write-Step 'Clean'
    foreach ($path in @((Join-Path $AppDir 'build'), (Join-Path $AndroidDir '.gradle'), $LogFile)) {
        if (Test-Path $path) {
            Remove-Item $path -Recurse -Force
            Write-Ok "Removed $path"
        }
    }
}

Write-Step 'Web assets'
Invoke-WebBuild
Update-WebAssets

Write-Step 'Launcher icons'
New-LauncherIcons -ResDir (Join-Path $AppDir 'src\main\res') -SourcePng (Join-Path $RepoRoot 'design\icon\icon-256.png')

Write-Step 'Gradle'
$task = 'assembleDebug'
$variant = 'debug'
if ($Release) { $task = 'assembleRelease'; $variant = 'release' }
$lines = Invoke-GradleBuild -Gradle $Gradle -Task $task

$gradleWarnings = @($lines | Where-Object { $_ -match '(?i)warning:' })
if ($gradleWarnings.Count -gt 0) {
    Write-Warn "$($gradleWarnings.Count) Gradle/Java warning line(s); see $LogFile"
    $gradleWarnings | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkYellow }
}

Write-Step 'APK'
$apkSource = Join-Path $AppDir "build\outputs\apk\$variant\app-$variant.apk"
if (-not (Test-Path $apkSource)) { Stop-Build "Gradle succeeded but $apkSource is missing" }
$apkTarget = Join-Path $OutDir $ApkFileName
Copy-Item $apkSource $apkTarget -Force
$apkSize = (Get-Item $apkTarget).Length
Write-Ok ("{0} ({1:N1} MB)" -f $apkTarget, ($apkSize / 1MB))

Write-Step 'Verify'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($apkTarget)
try {
    $entries = @($zip.Entries | ForEach-Object { $_.FullName })
} finally {
    $zip.Dispose()
}
$webEntries = @($entries | Where-Object { $_ -like 'assets/www/*' })
if (-not ($entries -contains 'assets/www/index.html')) {
    Stop-Build 'assets/www/index.html is not inside the APK'
}
Write-Ok "assets/www/index.html is bundled ($($webEntries.Count) web files in the APK)"

$buildTools = Get-BuildToolsDir $SdkPath
$badgingPath = Join-Path $OutDir 'aapt2-badging.txt'
if (-not $buildTools) {
    Write-Warn 'aapt2 not found; skipping the badging check.'
} else {
    $aapt2 = Join-Path $buildTools 'aapt2.exe'
    $badgingRun = Invoke-Native -FilePath $aapt2 -Arguments @('dump', 'badging', $apkTarget) -Quiet
    if ($badgingRun.Code -ne 0) { Stop-Build "aapt2 dump badging failed: $($badgingRun.Output -join ' ')" }
    $badging = $badgingRun.Output
    $badging | Out-File -FilePath $badgingPath -Encoding utf8
    $interesting = @($badging | Where-Object {
        $_ -match '^(package:|minSdkVersion:|targetSdkVersion:|uses-permission:)' -or
        $_ -match '^application-label:' -or
        $_ -match '^application-label-en:' -or
        $_ -match '^application-icon-' -or
        $_ -match '^(application:|launchable-activity:)'
    })
    Write-Host ''
    Write-Host '--- aapt2 dump badging (key lines) ---' -ForegroundColor Cyan
    foreach ($line in $interesting) { Write-Host $line }
    Write-Host "full badging: $badgingPath"
    if (-not ($badging -match "application-icon-\d+:")) {
        Write-Warn 'No application icon entry in the badging output'
    }
}

Write-Step 'Done'
Write-Host "APK     : $apkTarget"
Write-Host ("Size    : {0:N2} MB" -f ($apkSize / 1MB))
Write-Host "Log     : $LogFile"
Write-Host "Install : adb install -r `"$apkTarget`""
exit 0
