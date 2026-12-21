Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!include "windows-installer.nsh"

!define PRODUCT "Codex Desk Tunnel"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\io.github.zgfei12138.cxdt"
Name "${PRODUCT}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
SetCompressor zlib
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Codex Desk Tunnel contributors"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PRODUCT}.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 required."
    Abort
  ${EndIf}
FunctionEnd

Section
!ifdef ONLINE
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "windows-runtime.ps1"
  File "${WORK}/runtime.json"
  DetailPrint "Downloading Electron, PowerShell, OpenSSH and Node.js (about 300 MB)..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\windows-runtime.ps1" -Destination "$INSTDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "Download or installation failed. Check access to GitHub and nodejs.org, then retry."
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  File "${WORK}/payload/cxdt.ico"
  SetOutPath "$INSTDIR\resources"
  File /r /x vendor /x node.exe "${WORK}/payload/resources/*"
  SetOutPath "$INSTDIR"
!else
  SetOutPath "$INSTDIR"
  File /r "${WORK}/payload/*"
!endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\cxdt.ico"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${PRODUCT}.exe" "" "$INSTDIR\cxdt.ico"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${PRODUCT}.exe" "" "$INSTDIR\cxdt.ico"
  !insertmacro customInstall
SectionEnd

Section "Uninstall"
  !insertmacro ccdtPath "-Remove"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  DeleteRegKey HKCU "${KEY}"
  !include "${WORK}/remove.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
