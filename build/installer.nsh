; Custom NSIS uninstall cleanup for Omni Assistant
; Removes the one-time Auto-Admin Task Scheduler entry & legacy Startup Run values cleanly on uninstall.
; User data (%APPDATA%\omni-assistant) is preserved (deleteAppDataOnUninstall: false) so settings & API keys survive update reinstalls.

!macro customUnInstall
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "OmniAssistantAutoStart" /F'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Omni Assistant"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.Omni Assistant"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "omni-assistant"
!macroend
