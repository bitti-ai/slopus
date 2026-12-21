; NSIS updates can overwrite the existing installation without uninstalling it.
; Remove only the previous resource names after installing their replacements.
!macro SlopusRemoveOldNotice name
  IfFileExists "$INSTDIR\licenses\${name}" 0 +2
    Delete "$INSTDIR\${name}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro SlopusRemoveOldNotice "DirectStorage-LICENSE.txt"
  !insertmacro SlopusRemoveOldNotice "DirectStorage-NOTICES.txt"
  !insertmacro SlopusRemoveOldNotice "HTDemucs-LICENSE.txt"
  !insertmacro SlopusRemoveOldNotice "SheetSage2-LICENSE.txt"
  !insertmacro SlopusRemoveOldNotice "Whisper-LICENSE.txt"
!macroend
