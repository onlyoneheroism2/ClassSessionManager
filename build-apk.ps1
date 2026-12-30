$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$sdkRoot = Join-Path $env:LOCALAPPDATA "Android\Sdk"
$jdkRoot = Join-Path $env:ProgramFiles "Microsoft\jdk-21.0.13.103-hotspot"
$sdkManager = Join-Path $sdkRoot "cmdline-tools\latest\bin\sdkmanager.bat"
$gradleHome = Join-Path $env:LOCALAPPDATA "Programs\Gradle\gradle-8.9"
$gradle = Join-Path $gradleHome "bin\gradle.bat"

if (!(Test-Path (Join-Path $jdkRoot "bin\java.exe"))) {
    throw "Supported Java 21 runtime was not found at $jdkRoot."
}
$env:JAVA_HOME = $jdkRoot
$env:ANDROID_HOME = $sdkRoot
$env:ANDROID_SDK_ROOT = $sdkRoot
$env:Path = "$(Join-Path $jdkRoot 'bin');$env:Path"

$requiredSdkFiles = @(
    (Join-Path $sdkRoot "platform-tools\adb.exe"),
    (Join-Path $sdkRoot "platforms\android-35\android.jar"),
    (Join-Path $sdkRoot "build-tools\35.0.0\aapt.exe"),
    (Join-Path $sdkRoot "build-tools\35.0.0\apksigner.bat")
)
$missingSdkFiles = @($requiredSdkFiles | Where-Object { !(Test-Path $_) })
if ($missingSdkFiles.Count -gt 0 -and !(Test-Path $sdkManager)) {
    $toolsZip = Join-Path $env:TEMP "commandlinetools-win-13114758_latest.zip"
    $extractRoot = Join-Path $env:TEMP "aifly-android-commandlinetools"
    $latestTools = Join-Path $sdkRoot "cmdline-tools\latest"
    New-Item -ItemType Directory -Force -Path $sdkRoot, $extractRoot, $latestTools | Out-Null
    & curl.exe -L --fail --retry 2 -o $toolsZip "https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip"
    if ($LASTEXITCODE -ne 0) { throw "Android command-line tools download failed." }
    Expand-Archive -LiteralPath $toolsZip -DestinationPath $extractRoot -Force
    Move-Item -Path (Join-Path $extractRoot "cmdline-tools\*") -Destination $latestTools -Force
}
if ($missingSdkFiles.Count -gt 0) {
    if (!(Test-Path $sdkManager)) { throw "Android SDK manager was not available after setup." }
    $licenses = 1..100 | ForEach-Object { "y" }
    $licenses | & $sdkManager "--sdk_root=$sdkRoot" --licenses
    if ($LASTEXITCODE -ne 0) { throw "Android SDK license setup failed." }
    & $sdkManager "--sdk_root=$sdkRoot" "platform-tools" "platforms;android-35" "build-tools;35.0.0"
    if ($LASTEXITCODE -ne 0) { throw "Android SDK platform installation failed." }
}

if (!(Test-Path $gradle)) {
    $gradleZip = Join-Path $env:TEMP "gradle-8.9-bin.zip"
    $gradleParent = Split-Path -Parent $gradleHome
    New-Item -ItemType Directory -Force -Path $gradleParent | Out-Null
    & curl.exe -L --fail --retry 2 -o $gradleZip "https://repo.huaweicloud.com/gradle/gradle-8.9-bin.zip"
    if ($LASTEXITCODE -ne 0) { throw "Gradle download failed." }
    $actualHash = (Get-FileHash -LiteralPath $gradleZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne "d725d707bfabd4dfdc958c624003b3c80accc03f7037b5122c4b1d0ef15cecab") {
        throw "Gradle distribution checksum verification failed."
    }
    Expand-Archive -LiteralPath $gradleZip -DestinationPath $gradleParent -Force
}

& $gradle -p $projectRoot --no-daemon assembleDebug
if ($LASTEXITCODE -ne 0) { throw "Android debug build failed." }

$apk = Join-Path $projectRoot "app\build\outputs\apk\debug\app-debug.apk"
if (!(Test-Path $apk)) { throw "Build finished without producing the expected APK: $apk" }

$apksigner = Join-Path $sdkRoot "build-tools\35.0.0\apksigner.bat"
& $apksigner verify --verbose $apk
if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed." }

$desktop = [Environment]::GetFolderPath("Desktop")
$appBuildFile = Join-Path $projectRoot "app\build.gradle"
$versionMatch = [regex]::Match((Get-Content -LiteralPath $appBuildFile -Raw), 'versionName\s+"([^"]+)"')
if (!$versionMatch.Success) { throw "Could not read the app versionName from $appBuildFile." }
$deliveryName = ([char]0x8BFE).ToString() + ([char]0x65F6).ToString() + ([char]0x7C3F).ToString() + "-Android-v$($versionMatch.Groups[1].Value).apk"
$delivery = Join-Path $desktop $deliveryName
Copy-Item -LiteralPath $apk -Destination $delivery -Force
Get-Item -LiteralPath $delivery | Select-Object FullName, Length, LastWriteTime
