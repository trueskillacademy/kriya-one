# Hardware probe fixtures (NAT-VOX2)

What each machine's cheap OS queries print, for test/voicehw.test.ts and test/voiceselect.test.ts.

| Folder | Source |
|---|---|
| `gb10-desktop/` | **recorded** on gb10-desktop (DGX Spark, GB10, linux/arm64) on 12 Dec 2026: `LC_ALL=C lscpu`, `/proc/meminfo` (3 lines), `lspci -mm` (display lines), `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits`. |
| `oldwindows/` | **real facts, our layout**: CPU name, cores, RAM and Windows build from /shared/host-jobs/oldwindows-check2/report.txt ("Intel(R) Celeron(R) CPU  J1900  @ 1.99GHz · cores 4 · RAM 3.5 GB"); GPU name from the Settings screenshot (oldwindows-kriya-probe/screen-1508.png: "Intel(R) HD Graphics"); ~1 GB free from NAT-VOX1. The JSON is what server/voicehw.ts's PowerShell probe prints (ConvertTo-Json -Compress). The J1900 (Bay Trail) has no AVX (Intel ARK), so the ISA flags are false. AdapterRAM as Bay Trail drivers report it (shared memory). |
| `founder-mac/` | **real facts, our layout**: Apple M4, 16 GB, 10 cores, macOS 15.6.1 (/shared/host-jobs/v6-mac-webgpu/REPORT.md, mac-claude-hello-2/mac-report.txt: `machdep.cpu.brand_string` = Apple M4, SPDisplaysDataType "Chipset Model: Apple M4 / Metal Support: Metal 3"). sysctl lines in `sysctl -a` format; free memory is an estimate. |
| `win-laptop-8gb/` | **estimated from public specs** (no such machine on the fleet): a typical 8 GB Windows 11 laptop, Intel Core i5-1135G7 (4 cores / 8 threads, AVX2 + AVX-512), Intel Iris Xe. |
| `desktop-nvidia-32gb/` | **estimated from public specs**: a 32 GB Windows desktop, AMD Ryzen 7 5800X (8/16, AVX2), NVIDIA GeForce RTX 3060 12 GB. AdapterRAM is a uint32 in WMI, so a 12 GB card reports 4293918720 (capped): the probe reads the real VRAM from nvidia-smi when it is there. |
