@echo off
cd /d "%~dp0"
title Soiree unique - rien ne sera garde
set "NODE=%~dp0node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" start-one-night.js %*
if errorlevel 1 pause
