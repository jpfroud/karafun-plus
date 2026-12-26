# Photographie les écrans de KaraFun que montre le guide « Premiers pas » (Windows).
# Lancé par karafun.py, qui le lit en UTF-8 : lancé seul, Windows PowerShell 5.1 abîmerait
# les accents des noms cherchés dans KaraFun. Ne prend pas la souris : KaraFun est lu et
# touché par l'accessibilité de Windows. Il passe devant le temps de refermer ses menus.
# Écrit <écran>.png et ecrans.json (version, zones privées à masquer, écrans absents).
# Ne change aucun réglage : ouvre des menus et des onglets, puis les referme, même après une erreur.
param([Parameter(Mandatory)][ValidateSet('karafun', 'stage')][string]$Logiciel, [Parameter(Mandatory)][string]$Sortie)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Fenetre {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr d, uint f);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
'@
[void][Fenetre]::SetProcessDPIAware()
$nomProcessus = @{ karafun = 'KaraFun'; stage = 'KaraFun Stage' }[$Logiciel]
$processus = Get-Process $nomProcessus -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $processus) { throw "$nomProcessus n'est pas ouvert." }
if ([Fenetre]::IsIconic($processus.MainWindowHandle)) { throw "$nomProcessus est réduit dans la barre des tâches : le rouvrir." }
$racine = [Windows.Automation.AutomationElement]::FromHandle($processus.MainWindowHandle)
$script:ecrans = @(); $script:absents = @()

# Tout ce qui est visible, avec son nom, son type, sa place dans la fenêtre et sa coche.
function Get-Visible {
  $bord = $racine.Current.BoundingRectangle
  foreach ($element in $racine.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)) {
    try {
      $lu = $element.Current; $place = $lu.BoundingRectangle
      if (-not $lu.Name -or $lu.IsOffscreen -or $place.Width -le 0) { continue }
      $motif = $null; $coche = $null
      if ($element.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$motif)) { $coche = $motif.Current.ToggleState -eq 'On' }
      [pscustomobject]@{ element = $element; nom = $lu.Name; type = $lu.ControlType.ProgrammaticName -replace '^ControlType\.', ''; coche = $coche
        x = [int]($place.X - $bord.X); y = [int]($place.Y - $bord.Y); l = [int]$place.Width; h = [int]$place.Height }
    } catch [Windows.Automation.ElementNotAvailableException] { continue }
  }
}
# Ce qui se touche, jamais son simple texte ni sa ligne. `Haut` : seulement la barre des menus,
# car « Lecture » est aussi le bouton qui lance une chanson.
function Find-Visible([string]$Motif, [switch]$Haut) {
  Get-Visible | Where-Object { $_.nom -match $Motif -and $_.type -in 'Button', 'CheckBox', 'ComboBox', 'Hyperlink', 'MenuItem', 'RadioButton', 'TabItem' -and (-not $Haut -or $_.y -lt 40) } | Select-Object -First 1
}
function Invoke-Visible([string]$Motif, [switch]$Haut) {
  $cible = Find-Visible $Motif -Haut:$Haut
  if (-not $cible) { return $false }
  $controle = $null
  foreach ($geste in @(@([Windows.Automation.TogglePattern], 'Toggle'), @([Windows.Automation.ExpandCollapsePattern], 'Expand'), @([Windows.Automation.InvokePattern], 'Invoke'), @([Windows.Automation.SelectionItemPattern], 'Select'))) {
    if ($cible.element.TryGetCurrentPattern($geste[0]::Pattern, [ref]$controle)) { $controle.($geste[1])(); Start-Sleep -Milliseconds 700; return $true }
  }
  return $false
}
function Save-Ecran([string]$Nom, $Fenetre = $racine) {
  $bord = $Fenetre.Current.BoundingRectangle
  $image = New-Object Drawing.Bitmap ([int]$bord.Width), ([int]$bord.Height)
  $dessin = [Drawing.Graphics]::FromImage($image); $support = $dessin.GetHdc()
  [void][Fenetre]::PrintWindow([IntPtr]$Fenetre.Current.NativeWindowHandle, $support, 2)
  $dessin.ReleaseHdc($support); $dessin.Dispose()
  $image.Save((Join-Path $Sortie "$Nom.png")); $image.Dispose()
  # Une adresse suivie de six chiffres : le code. Le QR est la zone juste au-dessus.
  $prives = @(Get-Visible | Where-Object { $_.nom -match 'karafun\.\w+/\d{6}\b' } | ForEach-Object { , @($_.x, $_.y, $_.l, $_.h) })
  $script:ecrans += [pscustomobject]@{ nom = $Nom; code = $prives }
}
# Ferme le menu ou le panneau ouvert : KaraFun n'écoute Échap que si le curseur est dedans.
# Échap ne part jamais vers une autre fenêtre.
function Close-Panneau([string]$Motif) {
  $dedans = Find-Visible $Motif
  if (-not $dedans) { return }
  $dedans.element.SetFocus(); Start-Sleep -Milliseconds 300
  if ([Fenetre]::GetForegroundWindow() -eq $processus.MainWindowHandle) { [Fenetre]::keybd_event(27, 0, 0, [UIntPtr]::Zero); [Fenetre]::keybd_event(27, 0, 2, [UIntPtr]::Zero) }
  Start-Sleep -Milliseconds 600
  if (Find-Visible $Motif) { throw "« $Motif » est resté ouvert dans KaraFun : le fermer à la main." }
}
# Ouvre un menu ou une liste, photographie, referme. `Dedans` : une ligne qui n'existe qu'ouvert.
function Save-Menu([string]$Menu, [string]$Dedans, [string]$Nom, [switch]$Haut) {
  if (-not (Invoke-Visible "^$Menu$" -Haut:$Haut)) { $script:absents += "$Nom : « $Menu » introuvable"; return }
  try { if (Find-Visible $Dedans) { Save-Ecran $Nom } else { $script:absents += "$Nom : « $Menu » ne montre plus « $Dedans »" } } finally { Close-Panneau $Dedans }
}
# La liste au-dessus de la file de Stage, sans nom : ouverte et refermée par son propre
# contrôle. Rien n'y est touché : « Activer la rotation des chanteurs » s'y trouve.
function Save-Liste([string]$Dedans, [string]$Nom) {
  $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::ComboBox)
  $liste = $racine.FindFirst('Descendants', $condition); $controle = $null
  if (-not $liste -or -not $liste.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$controle)) { $script:absents += "$Nom : liste introuvable"; return }
  $controle.Expand(); Start-Sleep -Milliseconds 700
  try { if (Get-Visible | Where-Object { $_.nom -match $Dedans }) { Save-Ecran $Nom } else { $script:absents += "$Nom : la liste ne montre plus « $Dedans »" } }
  finally {
    $controle.Collapse(); Start-Sleep -Milliseconds 600
    if (Get-Visible | Where-Object { $_.nom -match $Dedans }) { throw 'La liste de la file est restée ouverte dans KaraFun Stage : la fermer à la main.' }
  }
}

# « Réglages » est une fenêtre à part : chacun de ses onglets est photographié, sans rien y toucher.
function Find-Reglages {
  $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::Window)
  $racine.FindAll('Descendants', $condition) | Where-Object { $_.Current.Name -eq 'Réglages' } | Select-Object -First 1
}
function Save-Reglages($Onglets) {
  if (-not (Find-Reglages) -and -not (Invoke-Visible '^Réglages$')) { $script:absents += 'reglages : « Réglages » introuvable'; return }
  $fenetre = Find-Reglages; $controle = $null
  if (-not $fenetre) { $script:absents += 'reglages : la fenêtre ne s''ouvre pas'; return }
  try {
    foreach ($nom in $Onglets.Keys) {
      $onglet = Get-Visible | Where-Object { $_.type -eq 'TabItem' -and $_.nom -match $Onglets[$nom] } | Select-Object -First 1
      if (-not $onglet -or -not $onglet.element.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$controle)) { $script:absents += "$nom : onglet introuvable"; continue }
      $controle.Select(); Start-Sleep -Milliseconds 700
      Save-Ecran $nom $fenetre
    }
  } finally {
    # Par sa croix, seul bouton sans nom en haut : fermée par Windows (WindowPattern.Close),
    # KaraFun la croit encore ouverte et n'ouvre plus aucune fenêtre avant d'être relancé.
    $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::Button)
    $haut = $fenetre.Current.BoundingRectangle.Y + 60
    $croix = $fenetre.FindAll('Descendants', $condition) | Where-Object { -not $_.Current.Name -and $_.Current.BoundingRectangle.Y -lt $haut } | Select-Object -First 1
    if ($croix -and $croix.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$controle)) { $controle.Invoke(); Start-Sleep -Milliseconds 700 }
    if (Find-Reglages) { throw '« Réglages » est resté ouvert dans KaraFun : le fermer à la main.' }
  }
}

$version = $processus.MainModule.FileVersionInfo.ProductVersion
$devant = [Fenetre]::GetForegroundWindow()
$panneau = '^Lien$'
try {
  Save-Ecran 'fenetre'
  Save-Menu 'Lecture' '^Démarrer en pause' 'pause' -Haut
  Save-Menu 'Options' '^Demander les options' 'options' -Haut
  if ((Find-Visible $panneau) -or ((Invoke-Visible '^Télécommande$') -and (Find-Visible '^Télécommande O(n|ff)$'))) {
    try {
      if (Find-Visible '^Télécommande Off$') { $script:absents += 'telecommande : la Télécommande est éteinte, laissée telle quelle' }
      else {
        [void](Invoke-Visible $panneau)
        Save-Ecran 'telecommande'
        foreach ($onglet in 'Participants', 'Permissions') {
          if (-not (Invoke-Visible "^$onglet$")) { $script:absents += "$($onglet.ToLower()) : onglet introuvable" }
          elseif ($onglet -eq 'Participants' -and -not (Get-Visible | Where-Object { $_.nom -match '^FileKaraoke' })) { $script:absents += "participants : relier d'abord File karaoké à $nomProcessus" }
          else { Save-Ecran $onglet.ToLower() }
        }
        [void](Invoke-Visible $panneau)
      }
    } finally { Close-Panneau $panneau }
  } else { $script:absents += 'telecommande : panneau « Télécommande » introuvable' }
  $onglets = [ordered]@{ 'reglages-file' = "^File d'attente$"; 'reglages-banniere' = '^Bannière défilante' }
  # La musique d'attente : un onglet dans KaraFun, un bouton rond dans Stage.
  if ($Logiciel -eq 'karafun') { $onglets['reglages-musique'] = "^Musique d'attente$" }
  Save-Reglages $onglets
  if ($Logiciel -eq 'stage') {
    Save-Liste 'la rotation des chanteurs' 'rotation'
    Save-Menu "Musique d'attente" "^Musique d'attente O(n|ff)$" 'musique'
  }
} finally {
  [void][Fenetre]::SetForegroundWindow($devant)
  [IO.File]::WriteAllText((Join-Path $Sortie 'ecrans.json'), (@{ version = $version; ecrans = $script:ecrans; absents = $script:absents } | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
}
