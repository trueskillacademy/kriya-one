# Builds the shell on Windows, and looks at the result without starting it. NOT RUN YET: written on Linux, see BUILD.md.
#   powershell -ExecutionPolicy Bypass -File native-shell\build-windows.ps1              x64 and arm64
#   powershell -ExecutionPolicy Bypass -File native-shell\build-windows.ps1 -Only x64    one of them
# Result: native-shell\out\, with the size and SHA-256 for server/osshellparts.ts
param([ValidateSet('x64', 'arm64', '')] [string] $Only = '')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command rustup -ErrorAction SilentlyContinue)) { throw 'Rust is missing: https://rustup.rs (it also asks for the Microsoft C++ Build Tools)' }
function Invoke-Checked {
  $file, $rest = $args
  & $file @rest
  if ($LASTEXITCODE -ne 0) { throw "$args ended with $LASTEXITCODE" }
}
# The Rust of rust-toolchain.toml, fetched if it is not there.
$rust = (Select-String -Path rust-toolchain.toml -Pattern '^channel = "(.+)"$').Matches[0].Groups[1].Value
Invoke-Checked rustup toolchain install $rust --profile minimal --no-self-update

$targetDir = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PSScriptRoot 'target' }
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
# The C runtime goes into the program: nobody has to install anything for it. And the file is public: no folder and no
# user name of the computer it was built on may stand in it.
$sep = [string][char]0x1f
$env:CARGO_ENCODED_RUSTFLAGS = @('-Ctarget-feature=+crt-static', "--remap-path-prefix=$env:USERPROFILE=/home", "--remap-path-prefix=$PSScriptRoot=/shell", "--remap-path-prefix=$cargoHome=/cargo") -join $sep

New-Item -ItemType Directory -Force out | Out-Null
Invoke-Checked cargo test --locked
$machines = @{ x64 = 0x8664; arm64 = 0xAA64 }
foreach ($pair in @(@('x86_64-pc-windows-msvc', 'x64'), @('aarch64-pc-windows-msvc', 'arm64'))) {
  $triple, $arch = $pair
  if ($Only -and $Only -ne $arch) { continue }
  Invoke-Checked rustup target add $triple
  Invoke-Checked cargo build --release --locked --target $triple
  $name = "kriya-app-shell-win32-$arch.exe"
  $f = Join-Path $PSScriptRoot "out\$name"
  Copy-Item (Join-Path $targetDir "$triple\release\kriya-app-shell.exe") $f -Force

  $bytes = [IO.File]::ReadAllBytes($f)
  $pe = [BitConverter]::ToInt32($bytes, 0x3c)
  if ([BitConverter]::ToUInt16($bytes, $pe + 4) -ne $machines[$arch]) { throw "$name is for another kind of processor" }
  # 2: a program with windows. 3 would open a black console behind each app.
  if ([BitConverter]::ToUInt16($bytes, $pe + 24 + 68) -ne 2) { throw "$name is not a program with windows" }
  $text = [Text.Encoding]::GetEncoding(28591).GetString($bytes)
  foreach ($folder in @($env:USERPROFILE, $PSScriptRoot, $cargoHome)) {
    if ($text.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "$name names a folder of this computer: $folder" }
  }
  foreach ($dll in @('vcruntime140.dll', 'msvcp140.dll')) {
    if ($text.IndexOf($dll, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "$name needs $dll, which not every Windows has" }
  }
  $hash = (Get-FileHash $f -Algorithm SHA256).Hash.ToLowerInvariant()
  "'win32-$arch': { file: '$name', size: $((Get-Item $f).Length), sha256: '$hash' },"
}
