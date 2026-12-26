# Builds the shell on Windows. NOT RUN YET: written on Linux, see BUILD.md.
#   powershell -ExecutionPolicy Bypass -File native-shell\build-windows.ps1
# Result: native-shell\out\, with the size and SHA-256 for server/osshellparts.ts
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { throw 'Rust is missing: https://rustup.rs (it also asks for the Microsoft C++ Build Tools)' }
function Run { & $args[0] $args[1..($args.Length - 1)]; if ($LASTEXITCODE -ne 0) { throw "$args ended with $LASTEXITCODE" } }
# The C runtime goes into the program: nobody has to install anything for it.
$env:RUSTFLAGS = '-C target-feature=+crt-static'
New-Item -ItemType Directory -Force out | Out-Null
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }
Run cargo test --locked
foreach ($pair in @(@('x86_64-pc-windows-msvc', 'x64'), @('aarch64-pc-windows-msvc', 'arm64'))) {
  Run rustup target add $pair[0]
  Run cargo build --release --locked --target $pair[0]
  $f = "out\kriya-app-shell-win32-$($pair[1]).exe"
  Copy-Item "$target\$($pair[0])\release\kriya-app-shell.exe" $f -Force
  $hash = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower()
  "'win32-$($pair[1])': { file: '$(Split-Path $f -Leaf)', size: $((Get-Item $f).Length), sha256: '$hash' },"
}
