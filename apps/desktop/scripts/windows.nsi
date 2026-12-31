Unicode true
RequestExecutionLevel user
ManifestSupportedOS all
SetCompressor /FINAL lzma
AllowSkipFiles off
Name "Clipopo"
OutFile "${OUTPUT}"
!define ROOT "$LOCALAPPDATA\Programs\Clipopo"
!define APP "$INSTDIR\app\Clipopo.exe"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Clipopo"
InstallDir "${ROOT}"
BrandingText "Clipopo ${VERSION}"
Var Staging

VIProductVersion "${FILEVERSION}"
VIAddVersionKey "ProductName" "Clipopo"
VIAddVersionKey "CompanyName" "Clipopo"
VIAddVersionKey "FileDescription" "Clipopo Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright Clipopo"

!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!define MUI_ICON "../resources/icons/clipopo.ico"
!define MUI_UNICON "../resources/icons/clipopo.ico"
!define MUI_ABORTWARNING
!define MUI_COMPONENTSPAGE_NODESC
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "${APP}"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(RemoveInfo)"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString DesktopLink ${LANG_ENGLISH} "Create a desktop shortcut"
LangString DesktopLink ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString RemoveInfo ${LANG_ENGLISH} "Remove Clipopo and its shortcuts? Your profile, notes and exported files will be kept."
LangString RemoveInfo ${LANG_SIMPCHINESE} "卸载 Clipopo 并移除快捷方式？个人资料、笔记和导出的文件都会保留。"
LangString Busy ${LANG_ENGLISH} "Close Clipopo and any other Clipopo installer before continuing."
LangString Busy ${LANG_SIMPCHINESE} "请先退出 Clipopo 并关闭其他安装或卸载窗口，然后重试。"
LangString Unsupported ${LANG_ENGLISH} "Clipopo requires 64-bit Windows 10 or later."
LangString Unsupported ${LANG_SIMPCHINESE} "Clipopo 需要 64 位 Windows 10 或更高版本。"
LangString Conflict ${LANG_ENGLISH} "This directory does not belong to this installation. No files were removed."
LangString Conflict ${LANG_SIMPCHINESE} "这个目录不属于当前安装，未删除文件。"
LangString Failed ${LANG_ENGLISH} "Unable to complete the operation. Check disk space and permissions, then try again."
LangString Failed ${LANG_SIMPCHINESE} "操作未完成。请检查磁盘空间和目录权限后重试。"

!macro Fail reason
  MessageBox MB_OK|MB_ICONSTOP "$(${reason})" /SD IDOK
  SetErrorLevel 1
  Abort
!macroend

!macro Init
  SetShellVarContext current
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\ClipopoSetup") p.r0 ?e'
  Pop $1
  ${If} $1 = 183
  ${OrIf} $0 = 0
    !insertmacro Fail Busy
  ${EndIf}
!macroend

; Never replace or recursively remove a directory selected with /D or _?=.
Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    !insertmacro Fail Unsupported
  ${EndIf}
  !insertmacro Init
  StrCpy $INSTDIR "${ROOT}"
  ${If} ${FileExists} "$INSTDIR\*.*"
    ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
    ${If} $0 != "$INSTDIR"
      !insertmacro Fail Conflict
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro Init
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $INSTDIR != "${ROOT}"
  ${OrIf} $0 != "$INSTDIR"
    !insertmacro Fail Conflict
  ${EndIf}
FunctionEnd

Function .onInstFailed
  ; Only clean up files created by this installer, never a pre-existing staging folder.
  ${If} $Staging = 1
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR\incoming"
    RMDir "$INSTDIR"
  ${EndIf}
FunctionEnd

!macro CheckRunning
  ${If} ${FileExists} "${APP}"
    ClearErrors
    FileOpen $0 "${APP}" a
    ${If} ${Errors}
      !insertmacro Fail Busy
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

Section "Clipopo ${VERSION}" Main
  SectionIn RO
  !insertmacro CheckRunning
  ; The ZIP updater owns app\ only. Keep the uninstaller outside the replaceable folder.
  ${If} ${FileExists} "$INSTDIR\previous\*.*"
  ${OrIf} ${FileExists} "$INSTDIR\incoming\*.*"
    !insertmacro Fail Conflict
  ${EndIf}
  ClearErrors
  SetOutPath "$INSTDIR\incoming"
  ${If} ${Errors}
    !insertmacro Fail Failed
  ${EndIf}
  StrCpy $Staging 1
  SetOverwrite on
  File /r "${PAYLOAD}/*"
  SetOutPath "$INSTDIR"
  ${If} ${Errors}
  ${OrIfNot} ${FileExists} "$INSTDIR\incoming\Clipopo.exe"
    !insertmacro Fail Failed
  ${EndIf}
  ClearErrors
  ${If} ${FileExists} "$INSTDIR\app\*.*"
    Rename "$INSTDIR\app" "$INSTDIR\previous"
    ${If} ${Errors}
      !insertmacro Fail Busy
    ${EndIf}
  ${EndIf}
  Rename "$INSTDIR\incoming" "$INSTDIR\app"
  ${If} ${Errors}
    Rename "$INSTDIR\previous" "$INSTDIR\app"
    !insertmacro Fail Failed
  ${EndIf}
  StrCpy $Staging 0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} ${Errors}
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR\app"
    Rename "$INSTDIR\previous" "$INSTDIR\app"
    RMDir "$INSTDIR"
    !insertmacro Fail Failed
  ${EndIf}
  WriteRegStr HKCU "${KEY}" "DisplayName" "Clipopo"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "Clipopo"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" '"${APP}",0'
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  SectionGetSize ${Main} $0
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $0
  SetOutPath "$INSTDIR\app"
  CreateShortcut "$SMPROGRAMS\Clipopo.lnk" "${APP}"
  ${If} ${Errors}
    !insertmacro Fail Failed
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\previous\Clipopo.exe"
    RMDir /r "$INSTDIR\previous"
  ${EndIf}
SectionEnd

Section "$(DesktopLink)"
  WriteRegDWORD HKCU "${KEY}" "DesktopShortcut" 1
  CreateShortcut "$DESKTOP\Clipopo.lnk" "${APP}"
  ${If} ${Errors}
    !insertmacro Fail Failed
  ${EndIf}
SectionEnd

Section "Uninstall"
  !insertmacro CheckRunning
  SetOutPath "$TEMP"
  ClearErrors
  RMDir /r "$INSTDIR\app"
  ${If} ${Errors}
    !insertmacro Fail Failed
  ${EndIf}
  Delete "$SMPROGRAMS\Clipopo.lnk"
  ReadRegDWORD $0 HKCU "${KEY}" "DesktopShortcut"
  ${If} $0 = 1
    Delete "$DESKTOP\Clipopo.lnk"
  ${EndIf}
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
