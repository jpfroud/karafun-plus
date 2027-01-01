# Essai de KaraFun sur une machine Windows jetable de GitHub (workflow « Essai KaraFun Windows »).
# Jamais de compte, de connexion ni de secret : aucun texte n'est tapé. KaraFun est lu et touché
# par l'accessibilité de Windows. À lancer avec PowerShell 7, qui lit ce fichier en UTF-8.
#   essai-karafun.ps1 <dossier de sortie> liaison   relie l'application à KaraFun (chaque jour)
#   essai-karafun.ps1 <dossier de sortie> complet   la même chose, avec des photos et la liste des écrans
# Codes de sortie : 0 tout marche ; 1 une étape a échoué ; 2 la liaison n'a pas pu être jugée.
param([Parameter(Mandatory)][string]$Sortie, [ValidateSet('liaison', 'complet')][string]$Mode = 'complet')
$ErrorActionPreference = 'Stop'
# Il installe KaraFun, le ferme et change la langue : jamais sur le PC d'un bar.
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'Cet essai ne se lance que sur une machine de GitHub.' }
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Ecran {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int etat);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
[void][Ecran]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $Sortie | Out-Null
$script:photos = 0
$script:telecommande = $false
$accueil = '^Découvrir l.app'
$bouton = '^Télécommande'
$adresseDuCode = 'karafun\.\w+/(\d{6})(?!\d)'

# Tout nombre de six chiffres est masqué : c'est la forme du code de la télécommande.
function Hide-Code([string]$Texte) { $Texte -replace '\d{6}', '••••••' -replace '[\r\n]+', ' ' }

# Tout ce qui est visible dans les fenêtres de KaraFun, avec son nom, son type et sa place.
$lecture = [Windows.Automation.CacheRequest]::new()
foreach ($champ in 'NameProperty', 'ControlTypeProperty', 'BoundingRectangleProperty', 'IsOffscreenProperty') { $lecture.Add([Windows.Automation.AutomationElement]::$champ) }
function Get-Visible {
  $siens = @((Get-Process KaraFun -ErrorAction SilentlyContinue).Id)
  $tout = [Windows.Automation.Condition]::TrueCondition
  foreach ($fenetre in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $tout)) {
    try {
      if ($fenetre.Current.ProcessId -notin $siens) { continue }
      $active = $lecture.Activate()
      try { $elements = $fenetre.FindAll('Subtree', $tout) } finally { $active.Dispose() }
    } catch { continue } # fenêtre refermée pendant la lecture
    foreach ($element in $elements) {
      $lu = $element.Cached; $place = $lu.BoundingRectangle
      if (-not $lu.Name -or $lu.IsOffscreen -or $place.IsEmpty -or $place.Width -le 0) { continue }
      [pscustomobject]@{ element = $element; nom = $lu.Name; type = $lu.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        x = [int]$place.X; y = [int]$place.Y; l = [int]$place.Width; h = [int]$place.Height }
    }
  }
}
function Wait-Visible([string]$Motif, [int]$Secondes) {
  for ($fin = (Get-Date).AddSeconds($Secondes); ;) {
    $vu = Get-Visible | Where-Object { $_.nom -match $Motif } | Select-Object -First 1
    if ($vu -or (Get-Date) -gt $fin) { return $vu }
    Start-Sleep -Seconds 1
  }
}
# Ce qui se touche, jamais son simple texte. Le plus haut d'abord : « Lecture » est un menu en haut
# de la fenêtre, et aussi le bouton qui lance une chanson.
function Find-Touche([string]$Motif) {
  Get-Visible | Where-Object { $_.nom -match $Motif -and $_.type -in 'Button', 'CheckBox', 'MenuItem', 'TabItem', 'RadioButton', 'Hyperlink' } | Sort-Object y | Select-Object -First 1
}
function Get-Coche($Cible) {
  $controle = $null
  if ($Cible.element.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$controle)) { return [string]$controle.Current.ToggleState }
  return ''
}
function Invoke-Touche([string]$Motif) {
  $cible = Find-Touche $Motif
  if (-not $cible) { Write-Host "RIEN pour /$Motif/"; return $false }
  $controle = $null
  foreach ($geste in @(@([Windows.Automation.InvokePattern], 'Invoke'), @([Windows.Automation.TogglePattern], 'Toggle'), @([Windows.Automation.ExpandCollapsePattern], 'Expand'), @([Windows.Automation.SelectionItemPattern], 'Select'))) {
    if ($cible.element.TryGetCurrentPattern($geste[0]::Pattern, [ref]$controle)) {
      $controle.($geste[1])()
      Write-Host "TOUCHÉ $($cible.type) $(Hide-Code $cible.nom) ($($geste[1]))"
      Start-Sleep -Seconds 2
      return $true
    }
  }
  Write-Host "INTOUCHABLE $($cible.type) $(Hide-Code $cible.nom)"
  return $false
}

# L'écran entier, sans jamais montrer le code. KaraFun peut le dessiner dans son image de salle, en
# haut à droite, que l'accessibilité ne lit pas : elle est toujours noircie. Télécommande ouverte,
# tout son panneau l'est aussi, même si le code y a changé de forme ; ailleurs, là où il est écrit.
function Save-Photo([string]$Nom) {
  $script:photos++
  $bord = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $vus = @(Get-Visible)
  $image = [Drawing.Bitmap]::new($bord.Width, $bord.Height)
  $dessin = [Drawing.Graphics]::FromImage($image)
  try {
    $dessin.CopyFromScreen($bord.Location, [Drawing.Point]::Empty, $bord.Size)
    $gauche, $bas = if ($script:telecommande) { 0.38, 0.68 } else { 0.6, 0.5 }
    $dessin.FillRectangle([Drawing.Brushes]::Black, [int]($bord.Width * $gauche), 0, $bord.Width, [int]($bord.Height * $bas))
    foreach ($prive in $vus | Where-Object { $_.nom -match '\d{6}' -and $_.h -lt 200 }) { $dessin.FillRectangle([Drawing.Brushes]::Black, $prive.x - 160, $prive.y - 320, $prive.l + 320, $prive.h + 340) }
    $image.Save((Join-Path $Sortie ('{0:d2}-{1}.png' -f $script:photos, $Nom)))
  } finally { $dessin.Dispose(); $image.Dispose() }
}
function Write-Ecran([string]$Nom) {
  $lignes = @(Get-Visible | ForEach-Object { "$($_.type) « $(Hide-Code $_.nom) » $($_.x),$($_.y) $($_.l)x$($_.h)" } | Select-Object -Unique -First 250 | ForEach-Object { $_.Substring(0, [Math]::Min(200, $_.Length)) })
  Write-Host "::group::Écran : $Nom ($($lignes.Count) éléments)"
  $lignes | ForEach-Object { Write-Host "  $_" }
  Write-Host '::endgroup::'
}
# Une photo impossible ne change pas le verdict.
function Save-Etape([string]$Nom, [switch]$Toujours) {
  if ($Mode -ne 'complet' -and -not $Toujours) { return }
  try { Write-Ecran $Nom; Save-Photo $Nom } catch { Write-Host "Photo « $Nom » impossible : $(Hide-Code $_.Exception.Message)" }
}
function Assert-Signature([string]$Fichier) {
  $signature = Get-AuthenticodeSignature $Fichier
  Write-Host "$(Split-Path $Fichier -Leaf), version $((Get-Item $Fichier).VersionInfo.ProductVersion), signature $($signature.Status), $($signature.SignerCertificate.Subject)"
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=RECISIO(,|$)') { throw "signature de $(Split-Path $Fichier -Leaf) refusée : rien n'est lancé" }
}

$resultat = 1
try {
  $systeme = Get-CimInstance Win32_OperatingSystem
  Write-Host "$($systeme.Caption) $($systeme.Version), $env:PROCESSOR_ARCHITECTURE, session $((Get-Process -Id $PID).SessionId), écran $([Windows.Forms.Screen]::PrimaryScreen.Bounds)"
  Write-Host "Carte graphique : $((Get-CimInstance Win32_VideoController).Name -join ', ') ; son : $((Get-CimInstance Win32_SoundDevice).Name -join ', ')"
  Set-WinUserLanguageList fr-FR -Force -WarningAction SilentlyContinue
  # Un écran trop étroit replie la barre d'outils. Sans cette commande, l'essai continue tel quel.
  try { Set-DisplayResolution -Width 1920 -Height 1080 -Force -WarningAction SilentlyContinue | Out-Null; Start-Sleep -Seconds 2 } catch { Write-Host "Taille de l'écran inchangée : $($_.Exception.Message)" }

  $installeur = Join-Path $env:RUNNER_TEMP 'KaraFun-Setup.exe'
  # Le réseau d'une machine qui démarre peut manquer une minute : vu au premier essai.
  & curl.exe -fsSL --retry 15 --retry-all-errors --retry-delay 15 --retry-max-time 300 --max-time 300 -o $installeur https://www.karafun.com/download/windows.html
  if ($LASTEXITCODE) { throw 'téléchargement impossible' }
  Assert-Signature $installeur
  $journal = Join-Path $env:RUNNER_TEMP 'installation.log'
  $pose = Start-Process $installeur -PassThru -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/ALLUSERS', "/LOG=`"$journal`""
  [void]$pose.Handle # sans elle, ExitCode reste vide
  if (-not $pose.WaitForExit(300000) -or $pose.ExitCode) {
    if (Test-Path $journal) { Get-Content $journal -Tail 30 | Write-Host }
    throw "installation impossible (code $(if ($pose.HasExited) { $pose.ExitCode } else { 'aucun après 5 minutes' }))"
  }
  $programme = Join-Path $env:ProgramFiles 'KaraFun\KaraFun.exe'
  if (-not (Test-Path $programme)) { throw "KaraFun.exe absent de $(Split-Path $programme)" }
  Assert-Signature $programme

  # Sans cette option, KaraFun ne décrit ses écrans qu'après avoir remarqué un lecteur d'écran.
  if (-not (Get-Process KaraFun -ErrorAction SilentlyContinue)) { Start-Process $programme -ArgumentList '--force-renderer-accessibility' }
  if (-not (Wait-Visible "$accueil|$bouton" 90)) {
    if (-not (Get-Process KaraFun -ErrorAction SilentlyContinue)) { throw 'KaraFun ne tourne plus' }
    throw 'KaraFun ne montre aucun écran connu'
  }
  foreach ($fenetre in Get-Process KaraFun | Where-Object MainWindowHandle -ne 0) { [void][Ecran]::ShowWindow($fenetre.MainWindowHandle, 3); [void][Ecran]::SetForegroundWindow($fenetre.MainWindowHandle) }
  Start-Sleep -Seconds 3
  Save-Etape 'ouverture'
  # La fenêtre qui propose un compte : KaraFun s'ouvre aussi sans.
  if ((Wait-Visible $accueil 10) -and (Invoke-Touche $accueil)) { Save-Etape 'apres-accueil' }
  # Puis celle qui demande à suivre l'utilisation.
  if (Wait-Visible '^Refuser$' 10) { [void](Invoke-Touche '^Refuser$'); Save-Etape 'apres-refus' }
  if (-not (Wait-Visible $bouton 20)) { throw 'bouton « Télécommande » introuvable' }

  # Comme le guide le demande : « Démarrer en pause » et « Demander les options » cochés.
  foreach ($reglage in @(@('^Lecture$', '^Démarrer en pause'), @('^Options$', '^Demander les options'))) {
    if (-not (Invoke-Touche $reglage[0])) { continue }
    Save-Etape "menu-$($reglage[0].Trim('^$'))"
    $ligne = Find-Touche $reglage[1]
    if (-not $ligne) { Write-Host "RIEN pour /$($reglage[1])/" }
    elseif ((Get-Coche $ligne) -ne 'On') { [void](Invoke-Touche $reglage[1]) }
    if (Find-Touche $reglage[1]) { [Windows.Forms.SendKeys]::SendWait('{ESC}'); Start-Sleep -Seconds 1 }
  }

  $script:telecommande = $true
  [void](Invoke-Touche $bouton)
  $adresse = Wait-Visible $adresseDuCode 20
  # Le code ne va que dans cette variable : GitHub le masque dans tout ce qui suit.
  if ($adresse -and $adresse.nom -match $adresseDuCode) { $code = $Matches[1]; Write-Host "::add-mask::$code" }
  Save-Etape 'telecommande'
  if (-not $code) { throw 'code de la télécommande introuvable' }

  Write-Host '== liaison'
  $env:CODE_KARAFUN = $code
  try { & node (Join-Path $PSScriptRoot '..\mac\essai-liaison.js'); $resultat = $LASTEXITCODE } finally { Remove-Item Env:CODE_KARAFUN }
  Save-Etape 'apres-liaison'
} catch {
  $raison = Hide-Code $_.Exception.Message
  Write-Host "ÉCHEC : $raison (ligne $($_.InvocationInfo.ScriptLineNumber))"
  # Aussi en tête de la page de l'exécution, que l'alerte ouvre.
  if ($env:GITHUB_STEP_SUMMARY) { "## KaraFun pour Windows : $raison`n" | Add-Content $env:GITHUB_STEP_SUMMARY }
}
if ($resultat) { Save-Etape 'echec' -Toujours }
Get-Process KaraFun -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
exit $resultat
