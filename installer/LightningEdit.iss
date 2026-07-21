; Lightning Edit v3.1.2 — Windows installer
; Builds with Inno Setup 6 (ISCC.exe). Installs into the per-user CEP
; extensions folder (no admin required) and unlocks PlayerDebugMode so
; Premiere loads an unsigned panel.
;
; Build: "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" installer\LightningEdit.iss

#define MyAppName "Lightning Edit"
#define MyAppVersion "3.1.2"
#define MyAppPublisher "Amin Media"
#define MyExtensionId "com.amin.lightningedit"

[Setup]
AppId={{B7E6E6C1-6E63-4E2A-9C7E-2B6E6F5E8A31}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={userappdata}\Adobe\CEP\extensions\{#MyExtensionId}
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=Install_Lightning_Edit_v3.1
Compression=lzma2/normal
SolidCompression=yes
SetupIconFile=..\img\logo.ico
UninstallDisplayIcon={app}\img\logo.png
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
DirExistsWarning=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
; Whole extension folder, minus dev-only files (git, handoff notes, the
; manual .reg unlock which [Registry] below replaces, this repo's README).
Source: "..\CSXS\*"; DestDir: "{app}\CSXS"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\img\*"; DestDir: "{app}\img"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\js\*"; DestDir: "{app}\js"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\assets\*"; DestDir: "{app}\assets"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\index.html"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\script.jsx"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\lil shake.prfpset"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
; PlayerDebugMode lets Premiere load this unsigned panel. Covers the CSXS
; runtime versions used by Premiere Pro CC 2019 through the current 2026
; release (9-16); harmless to set versions the installed Premiere doesn't use.
Root: HKCU; Subkey: "Software\Adobe\CSXS.9";  ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.10"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.11"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.12"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.13"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.14"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.15"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"
Root: HKCU; Subkey: "Software\Adobe\CSXS.16"; ValueType: string; ValueName: "PlayerDebugMode"; ValueData: "1"

[Code]
procedure InitializeWizard;
begin
  WizardForm.WelcomeLabel2.Caption :=
    'This installs Lightning Edit ' + '{#MyAppVersion}' + ' — the Premiere Pro automatic ' +
    'editing panel — into your Adobe CEP extensions folder and enables the ' +
    'debug mode Premiere needs to load it (no admin rights required).' + #13#10#13#10 +
    'Close Premiere Pro before continuing. After install, open it and find ' +
    'the panel under Window > Extensions > Lightning Edit.';
end;

[UninstallDelete]
Type: filesandordirs; Name: "{app}"
