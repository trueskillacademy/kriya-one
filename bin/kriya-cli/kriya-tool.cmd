@echo off
rem NAT-SHELL1 - kriya-tool (docs/KRIYA-TOOL.md): on every Kriya session's PATH.
set "_NODE=%KRIYA_NATIVE_NODE%"
if "%_NODE%"=="" set "_NODE=node"
"%_NODE%" "%~dp0main.mjs" kriya-tool %*
