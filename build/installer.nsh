# Extra installer page: ask whether to put a shortcut on the desktop.
# (The install-folder page comes from "oneClick": false in package.json.)
!include nsDialogs.nsh

# Variables are declared here so the separate uninstaller build (which has no pages) doesn't warn about them.
!macro customPageAfterChangeDir
  Var DesktopCheck
  Var WantDesktop

  Function DesktopPageShow
    ${if} ${isUpdated}
      Abort
    ${endif}
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateLabel} 0 0 100% 24u "Choose extra options, then click Install."
    Pop $0
    ${NSD_CreateCheckbox} 0 32u 100% 12u "Put a Table Share shortcut on the desktop"
    Pop $DesktopCheck
    ${NSD_Check} $DesktopCheck
    nsDialogs::Show
  FunctionEnd

  Function DesktopPageLeave
    ${NSD_GetState} $DesktopCheck $WantDesktop
    ${if} $WantDesktop == ${BST_CHECKED}
      StrCpy $WantDesktop "1"
    ${else}
      StrCpy $WantDesktop "0"
    ${endif}
  FunctionEnd

  Page custom DesktopPageShow DesktopPageLeave
!macroend

# The template always makes the desktop shortcut on a fresh install; remove it if the box was cleared.
# Silent installs never show the page, so $WantDesktop stays empty and the shortcut is kept.
!macro customInstall
  ${if} $WantDesktop == "0"
    Delete "$newDesktopLink"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${endif}
!macroend

# Always install for the current user only: skips the "all users / just me" page.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
