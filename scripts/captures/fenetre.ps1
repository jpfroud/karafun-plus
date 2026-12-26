# Photographie les écrans de KaraFun que montre le guide « Premiers pas » (Windows).
# Lancé par karafun.py, qui le lit en UTF-8 : lancé seul, Windows PowerShell 5.1 abîmerait
# les accents des noms cherchés dans KaraFun. Ne prend ni la souris ni l'écran : KaraFun est lu et touché par
# l'accessibilité de Windows, et photographié même derrière une autre fenêtre.
# Écrit <écran>.png et ecrans.json (version, zones privées à masquer, écrans absents).
# Chaque réglage touché est remis comme il était, même après une erreur.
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
function Find-Visible([string]$Motif) { Get-Visible | Where-Object { $_.nom -match $Motif -and $_.type -ne 'Text' } | Select-Object -First 1 }
function Invoke-Visible([string]$Motif) {
  $cible = Find-Visible $Motif
  if (-not $cible) { return $false }
  $controle = $null
  foreach ($geste in @(@([Windows.Automation.TogglePattern], 'Toggle'), @([Windows.Automation.ExpandCollapsePattern], 'Expand'), @([Windows.Automation.InvokePattern], 'Invoke'), @([Windows.Automation.SelectionItemPattern], 'Select'))) {
    if ($cible.element.TryGetCurrentPattern($geste[0]::Pattern, [ref]$controle)) { $controle.($geste[1])(); Start-Sleep -Milliseconds 700; return $true }
  }
  return $false
}
function Save-Ecran([string]$Nom) {
  $bord = $racine.Current.BoundingRectangle
  $image = New-Object Drawing.Bitmap ([int]$bord.Width), ([int]$bord.Height)
  $dessin = [Drawing.Graphics]::FromImage($image); $support = $dessin.GetHdc()
  [void][Fenetre]::PrintWindow($processus.MainWindowHandle, $support, 2)
  $dessin.ReleaseHdc($support); $dessin.Dispose()
  $image.Save((Join-Path $Sortie "$Nom.png")); $image.Dispose()
  # Une adresse suivie de six chiffres : le code. Le QR est la zone juste au-dessus.
  $prives = @(Get-Visible | Where-Object { $_.nom -match 'karafun\.\w+/\d{6}\b' } | ForEach-Object { , @($_.x, $_.y, $_.l, $_.h) })
  $script:ecrans += [pscustomobject]@{ nom = $Nom; code = $prives }
}
# Ouvre un menu du haut, photographie, referme.
function Save-Menu([string]$Menu, [string]$Nom) {
  if (-not (Invoke-Visible "^$Menu$")) { $script:absents += "$Nom : menu « $Menu » introuvable"; return }
  try { Save-Ecran $Nom } finally { Close-Menu $Menu }
}
function Close-Menu([string]$Menu) {
  $ouvert = Find-Visible "^$Menu$"; $motif = $null
  if ($ouvert -and $ouvert.element.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$motif) -and $motif.Current.ExpandCollapseState -eq 'Expanded') { $motif.Collapse() }
  Start-Sleep -Milliseconds 400
}

$version = $processus.MainModule.FileVersionInfo.ProductVersion
try {
  Save-Ecran 'fenetre'
  Save-Menu 'Lecture' 'pause'
  Save-Menu 'Options' 'options'
  $dejaOuverte = [bool](Find-Visible '^Télécommande O(n|ff)$')
  if ($dejaOuverte -or (Invoke-Visible '^Télécommande$')) {
    try {
      if (Find-Visible '^Télécommande Off$') { $script:absents += 'telecommande : la Télécommande est éteinte, laissée telle quelle' }
      else {
        Save-Ecran 'telecommande'
        if ($Logiciel -eq 'stage') {
          foreach ($onglet in 'Participants', 'Permissions') { if (Invoke-Visible "^$onglet$") { Save-Ecran $onglet.ToLower() } else { $script:absents += "$($onglet.ToLower()) : onglet introuvable" } }
          [void](Invoke-Visible '^Lien$')
        }
      }
    } finally { if (-not $dejaOuverte) { [void](Invoke-Visible '^Télécommande$') } }
  } else { $script:absents += 'telecommande : bouton « Télécommande » introuvable' }
  # Seulement ouvrir la liste : jamais toucher « Activer la rotation des chanteurs ».
  if ($Logiciel -eq 'stage') { Save-Menu "File d'attente" 'rotation' }
} finally {
  [IO.File]::WriteAllText((Join-Path $Sortie 'ecrans.json'), (@{ version = $version; ecrans = $script:ecrans; absents = $script:absents } | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))
}
