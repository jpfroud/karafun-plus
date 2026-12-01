#!/usr/bin/env bash
# Hooks Claude Code du projet : installation automatique de gstack au
# démarrage, rappel du parcours à chaque demande, refus des compétences si
# gstack manque. Un faux dépôt gstack et un faux bun remplacent les vrais :
# aucun téléchargement.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
START="$ROOT/.claude/hooks/gstack-session-start.sh"
CHECK="$ROOT/.claude/hooks/check-gstack.sh"
INSTALL="$ROOT/.claude/hooks/install-gstack.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail() { echo "ÉCHEC : $*" >&2; exit 1; }

# Lit hookSpecificOutput.<champ> dans un JSON (échoue si le JSON est invalide).
field() { node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(String(j.hookSpecificOutput[process.argv[1]]))' "$1"; }

# Faux dépôt gstack : bin/ est versionné comme dans le vrai ; setup note ses
# arguments et crée les compétences de l'agent demandé (noms courts pour Claude
# Code, le défaut de gstack hors terminal).
FAKE="$WORK/faux-gstack"; mkdir -p "$FAKE/bin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >>"$HOME/config-args"\n' >"$FAKE/bin/gstack-config"
chmod +x "$FAKE/bin/gstack-config"
cat >"$FAKE/setup" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >"$HOME/setup-args"
printf '%s\n' "${GSTACK_SKIP_PLAYWRIGHT:-}" >"$HOME/setup-skip"
[ "${FAUX_SETUP_ECHEC:-0}" = 1 ] && { echo "setup en échec" >&2; exit 3; }
[ "${FAUX_SETUP_LENT:-0}" = 1 ] && sleep 20
case " $* " in
  *" --host codex "*)
    mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills/gstack-review"
    echo ok >"${CODEX_HOME:-$HOME/.codex}/skills/gstack-review/SKILL.md" ;;
  *)
    mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/review"
    echo ok >"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/review/SKILL.md" ;;
esac
exit 0
EOF
git -C "$FAKE" init -q && git -C "$FAKE" add -A &&
  git -C "$FAKE" -c user.name=test -c user.email=test@example.invalid commit -qm faux || fail "faux dépôt"
TOOLS="$WORK/outils"; mkdir -p "$TOOLS"; printf '#!/usr/bin/env bash\nexit 0\n' >"$TOOLS/bun"; chmod +x "$TOOLS/bun"

# Environnement maîtrisé : pas de session web ni de gstack existant, et pas
# de CODEX_HOME réel (le faux setup y écrirait ses compétences de test).
quiet_env() { env -u GSTACK_ROOT -u GSTACK_STATE_ROOT -u GSTACK_HOME -u GSTACK_STATE_DIR -u CODEX_HOME -u CLAUDE_CONFIG_DIR -u CLAUDE_CODE_REMOTE -u CLAUDE_ENV_FILE -u GSTACK_CHROMIUM_PATH -u GSTACK_SKIP_PLAYWRIGHT -u CLAUDE_PROJECT_DIR "$@"; }
run_start() { local home="$1"; shift; printf '%s' '{"hook_event_name":"SessionStart","source":"startup"}' |
  quiet_env HOME="$home" GSTACK_AUTO_INSTALL=0 "$@" bash "$START" SessionStart; }
run_auto() { local home="$1"; shift; printf '{}' |
  quiet_env HOME="$home" PATH="$TOOLS:$PATH" GSTACK_REPO_URL="$FAKE" "$@" bash "$START" SessionStart; }
run_check() { printf '%s' '{"tool_name":"Skill"}' | quiet_env HOME="$1" bash "$CHECK" 2>/dev/null; }
# Compétence visible par Claude Code : skill_visible <dossier personnel> [nom].
skill_visible() { mkdir -p "$1/.claude/skills/${2:-review}"; echo ok >"$1/.claude/skills/${2:-review}/SKILL.md"; }

# 1. Installation automatique désactivée : rappel non bloquant, rien n'est créé.
empty="$WORK/vide"; mkdir -p "$empty"
out="$(run_start "$empty")" || fail "le démarrage ne doit jamais échouer"
[ "$(printf '%s' "$out" | field hookEventName)" = "SessionStart" ] || fail "événement SessionStart attendu"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "absence de gstack non signalée"
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_AUTO_INSTALL=0' || fail "raison de l'échec absente"
printf '%s' "$out" | field additionalContext | grep -q 'install-gstack.sh' || fail "commande pour réessayer absente"
[ -z "$(ls -A "$empty")" ] || fail "rien ne doit être créé quand l'installation est désactivée"
out="$(run_check "$empty")"; code=$?
[ "$code" = "2" ] || fail "les compétences doivent être refusées sans gstack (code $code)"
[ "$(printf '%s' "$out" | field permissionDecision)" = "deny" ] || fail "refus PreToolUse attendu"
printf '%s' "$out" | field permissionDecisionReason | grep -q 'install-gstack.sh claude' || fail "le refus doit indiquer l'installateur pour Claude Code"

# 2. gstack absent : le démarrage l'installe (mode équipe), une seule fois.
home="$WORK/auto"; mkdir -p "$home"
out="$(run_auto "$home")" || fail "démarrage avec installation"
printf '%s' "$out" | field additionalContext |
  grep -q "^GSTACK_OK : gstack vient d'être installé automatiquement ($home/.claude/skills/gstack)" || fail "installation automatique non faite"
[ -d "$home/.claude/skills/gstack/bin" ] && [ -f "$home/.claude/skills/gstack/setup" ] || fail "gstack absent après installation"
[ "$(cat "$home/setup-args")" = "--team" ] || fail "setup doit être lancé en mode équipe (reçu : $(cat "$home/setup-args"))"
[ "$(cat "$home/setup-skip")" = "0" ] || fail "Chromium ne doit être sauté que dans une session web"
[ "$(run_check "$home")" = "{}" ] || fail "compétences refusées après installation"
rm -f "$home/setup-args"
out="$(run_auto "$home")" || fail "second démarrage"
printf '%s' "$out" | field additionalContext | grep -q "^GSTACK_OK : gstack est installé" || fail "second démarrage"
# Au démarrage aussi, la table de routage accompagne GSTACK_OK.
for route in "l'annoncer en une ligne" "→ build-check" "→ review" "ne jamais passer ce choix sous silence" \
  "le dernier commit envoyé sur chaque branche"; do
  printf '%s' "$out" | field additionalContext | grep -qF "$route" || fail "table de routage absente au démarrage : $route"
done
[ ! -e "$home/setup-args" ] || fail "gstack ne doit pas être réinstallé"

# 3. Échecs : jamais bloquants, raison donnée, rien de faussement « installé ».
home="$WORK/echec-setup"; mkdir -p "$home"
out="$(run_auto "$home" FAUX_SETUP_ECHEC=1)" || fail "un échec ne doit pas bloquer le démarrage"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*installation de gstack échouée (code 3' || fail "échec de setup non signalé"
[ ! -e "$home/.claude/skills/gstack" ] || fail "un setup en échec ne doit pas laisser gstack pour installé"
grep -q 'setup en échec' "$home/.gstack/installation-auto.log" || fail "journal d'installation incomplet"
[ "$(run_check "$home")" != "{}" ] || fail "compétences acceptées après un échec"
out="$(run_auto "$home")" || fail "nouvel essai"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_OK' || fail "le démarrage suivant doit réessayer"

# Setup trop long : arrêté avant le délai du hook, puis repris à la session suivante.
home="$WORK/trop-long"; mkdir -p "$home"
started=$(date +%s)
out="$(run_auto "$home" FAUX_SETUP_LENT=1 GSTACK_INSTALL_BUDGET_SEC=3)" || fail "setup trop long : démarrage bloqué"
[ $(( $(date +%s) - started )) -lt 15 ] || fail "le setup trop long doit être arrêté à la fin du budget"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*installation de gstack trop longue' || fail "dépassement du délai non signalé"
[ ! -e "$home/.claude/skills/gstack" ] || fail "un setup arrêté ne doit pas laisser gstack pour installé"

home="$WORK/echec-depot"; mkdir -p "$home"
out="$(run_auto "$home" GSTACK_REPO_URL="$WORK/inexistant")" || fail "dépôt introuvable : démarrage bloqué"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*téléchargement de gstack impossible' || fail "échec du clonage non signalé"
[ -z "$(ls -A "$home/.claude/skills" 2>/dev/null)" ] || fail "clonage partiel laissé en place"

no_bun_path="$(printf '%s' "$PATH" | tr ':' '\n' | while IFS= read -r d; do
  [ -n "$d" ] && [ ! -e "$d/bun" ] && [ ! -e "$d/bun.exe" ] && printf '%s:' "$d"; done)"
home="$WORK/sans-bun"; mkdir -p "$home"
out="$(printf '{}' | quiet_env HOME="$home" PATH="$no_bun_path" GSTACK_REPO_URL="$FAKE" bash "$START")" || fail "sans bun"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*bun est requis' || fail "bun manquant non signalé"

home="$WORK/verrou"; mkdir -p "$home/.gstack/installation-auto.lock"
out="$(run_auto "$home" GSTACK_LOCK_WAIT_SEC=0)" || fail "verrou"
printf '%s' "$out" | field additionalContext | grep -q 'autre installation de gstack est en cours' || fail "installation concurrente non signalée"
# Verrou laissé par une installation tuée en route : retiré, l'installation se fait.
if touch -d '20 minutes ago' "$home/.gstack/installation-auto.lock" 2>/dev/null; then
  out="$(run_auto "$home" GSTACK_LOCK_WAIT_SEC=0)" || fail "verrou ancien"
  printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_OK' || fail "un verrou ancien ne doit pas bloquer l'installation"
  [ ! -e "$home/.gstack/installation-auto.lock" ] || fail "verrou non libéré après l'installation"
fi

# 4. Codex : compétences gstack-* (noms préfixés) installées par le même script.
home="$WORK/codex"; mkdir -p "$home/.claude/skills"
git clone -q "$FAKE" "$home/.claude/skills/gstack" 2>/dev/null || fail "gstack déjà installé pour Claude Code"
dir="$(quiet_env HOME="$home" PATH="$TOOLS:$PATH" bash "$INSTALL" codex </dev/null)" || fail "installation Codex"
[ "$dir" = "$home/.claude/skills/gstack" ] || fail "dossier gstack attendu pour Codex (reçu : $dir)"
[ "$(cat "$home/setup-args")" = "--host codex --prefix" ] || fail "commande Codex officielle attendue"
[ -f "$home/.codex/skills/gstack-review/SKILL.md" ] || fail "compétences Codex absentes"
[ -d "$home/.claude/skills/gstack/bin" ] || fail "une installation existante ne doit pas être déplacée"

# Codex avec GSTACK_ROOT : la source est choisie, mais les compétences
# gstack-* restent exigées (revue Codex de la PR #7).
home="$WORK/codex-root"; mkdir -p "$home"
git clone -q "$FAKE" "$home/source-gstack" 2>/dev/null || fail "source GSTACK_ROOT"
dir="$(quiet_env HOME="$home" GSTACK_ROOT="$home/source-gstack" PATH="$TOOLS:$PATH" bash "$INSTALL" codex </dev/null)" ||
  fail "installation Codex avec GSTACK_ROOT"
[ "$dir" = "$home/source-gstack" ] || fail "GSTACK_ROOT doit rester la source (reçu : $dir)"
[ "$(cat "$home/setup-args" 2>/dev/null)" = "--host codex --prefix" ] || fail "GSTACK_ROOT ne doit pas dispenser des compétences Codex"
[ -f "$home/.codex/skills/gstack-review/SKILL.md" ] || fail "compétences Codex absentes avec GSTACK_ROOT"

# Seconde session pendant le setup d'une première : gstack n'est pas encore
# prêt même si bin/ existe (revue Codex de la PR #7).
home="$WORK/concurrente"; mkdir -p "$home/.claude/skills" "$home/.gstack/installation-auto.lock"
git clone -q "$FAKE" "$home/.claude/skills/gstack" 2>/dev/null || fail "installation en cours simulée"
skill_visible "$home"
out="$(run_auto "$home" GSTACK_LOCK_WAIT_SEC=0)" || fail "seconde session bloquée"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*autre installation de gstack est en cours' ||
  fail "une installation en cours ne doit pas passer pour terminée"
( sleep 2; rmdir "$home/.gstack/installation-auto.lock" ) &
started=$(date +%s)
out="$(run_auto "$home" GSTACK_LOCK_WAIT_SEC=20)" || fail "seconde session en attente"
wait
[ $(( $(date +%s) - started )) -ge 2 ] || fail "la seconde session doit attendre la fin de la première"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_OK' || fail "gstack prêt après la première installation"
[ ! -e "$home/setup-args" ] || fail "la seconde session ne doit pas relancer setup"

# 5. Session web Claude Code : Chromium préinstallé, rien à télécharger.
home="$WORK/web"; mkdir -p "$home" "$WORK/pw"
printf '#!/bin/sh\n' >"$WORK/pw/chromium"; chmod +x "$WORK/pw/chromium"
: >"$WORK/env-session"
out="$(run_auto "$home" CLAUDE_CODE_REMOTE=true CLAUDE_ENV_FILE="$WORK/env-session" PLAYWRIGHT_BROWSERS_PATH="$WORK/pw")" || fail "session web"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_OK' || fail "installation en session web"
[ "$(cat "$home/setup-skip")" = "1" ] || fail "le téléchargement de Chromium doit être sauté en session web"
grep -q "^export GSTACK_CHROMIUM_PATH=.*pw/chromium" "$WORK/env-session" || fail "chemin de Chromium non transmis à gstack"
# Statistiques de gstack refusées par l'utilisateur (1er décembre 2026) : un
# conteneur neuf ne repose pas la question ; une réponse déjà notée reste.
[ "$(cat "$home/config-args" 2>/dev/null)" = "set telemetry off" ] || fail "statistiques de gstack non coupées"
[ -e "$home/.gstack/.telemetry-prompted" ] || fail "réponse sur les statistiques non notée"
rm -f "$home/config-args"
run_auto "$home" CLAUDE_CODE_REMOTE=true CLAUDE_ENV_FILE="$WORK/env-session" PLAYWRIGHT_BROWSERS_PATH="$WORK/pw" >/dev/null || fail "session web suivante"
[ ! -e "$home/config-args" ] || fail "une réponse déjà notée sur les statistiques ne doit pas être réécrite"

# 6. Rappel à chaque demande : jamais d'installation, jamais de blocage.
home="$WORK/rappel"; mkdir -p "$home"
out="$(printf '{}' | quiet_env HOME="$home" PATH="$TOOLS:$PATH" GSTACK_REPO_URL="$FAKE" bash "$START" UserPromptSubmit)" || fail "rappel"
[ "$(printf '%s' "$out" | field hookEventName)" = "UserPromptSubmit" ] || fail "événement UserPromptSubmit attendu"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*install-gstack.sh' || fail "rappel sans gstack"
[ -z "$(ls -A "$home")" ] || fail "le rappel ne doit rien installer"
mkdir -p "$home/.claude/skills/gstack/bin"; skill_visible "$home"
out="$(printf '{}' | quiet_env HOME="$home" bash "$START" UserPromptSubmit)" || fail "rappel avec gstack"
printf '%s' "$out" | field additionalContext | grep -q '^gstack : .*review avant livraison' || fail "parcours non rappelé"
# Table de routage (modèle RetroGemini) : choix annoncé, aucune omission silencieuse.
for route in "l'annoncer en une ligne" "→ build-check" "→ spec" "→ qa" "→ review" "aucune commande gstack" "ne jamais passer ce choix sous silence"; do
  printf '%s' "$out" | field additionalContext | grep -qF "$route" || fail "table de routage incomplète : $route"
done
# Regression: gstack 1.98 (GST-1717) a retiré investigate ; la table ne doit
# plus l'imposer, et un défaut suit la règle de gstack (test ciblé d'abord).
printf '%s' "$out" | field additionalContext | grep -q 'investigate' && fail "investigate (retiré par gstack 1.98) encore imposé"
printf '%s' "$out" | field additionalContext | grep -qF "test ciblé qui échoue" || fail "règle de gstack pour un défaut absente"
# Regression: gstack 1.103 a renommé verify en build-check ; la table ne doit
# plus annoncer verify (même garde que gstack-gate.test.js et gstack-hook.test.ps1).
printf '%s' "$out" | field additionalContext | grep -qF '→ verify' && fail "verify (renommé build-check par gstack 1.103) encore annoncé"
# Regression: gstack 1.99.5 a rendu plan-eng-review (GST-2726), retiré en 1.98
# (GST-1698) : un plan à challenger y passe de nouveau.
printf '%s' "$out" | field additionalContext | grep -qF "plan à challenger → plan-eng-review" || fail "plan-eng-review (revenu en gstack 1.99.5) absent de la table"
# Regression: gstack 1.98 (GST-1717) — une compétence de la table absente de
# gstack (retirée par une mise à jour automatique) est signalée à chaque
# demande, sans bloquer ; ce faux gstack n'a encore aucune compétence.
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_INCOMPLET : .*build-check' || fail "compétences de la table absentes non signalées"
for skill in build-check spec plan-eng-review qa qa-only review health document-release; do
  mkdir -p "$home/.claude/skills/gstack/$skill" && echo ok >"$home/.claude/skills/gstack/$skill/SKILL.md"
done
out="$(printf '{}' | quiet_env HOME="$home" bash "$START" UserPromptSubmit)" || fail "rappel avec gstack complet"
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_INCOMPLET' && fail "gstack complet signalé incomplet"
rm -rf "$home/.claude/skills/gstack/qa-only"
out="$(printf '{}' | quiet_env HOME="$home" bash "$START" UserPromptSubmit)" || fail "rappel, une compétence manque"
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_INCOMPLET : [^.]*qa-only' || fail "compétence qa-only manquante non signalée"
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_INCOMPLET : [^.]*build-check' && fail "seule qa-only manque"
mkdir -p "$home/.claude/skills/gstack/qa-only" && echo ok >"$home/.claude/skills/gstack/qa-only/SKILL.md"
# Regression: gstack 1.98 (GST-1698) — une compétence retirée peut garder son
# dossier dans les sources (plan-eng-review jusqu'à son retour en 1.99.5) :
# seule la liste GSTACK_RETIRED_SKILLS de gstack dit qu'elle n'est plus
# installée. Ce faux registre retire health, compétence de la table.
mkdir -p "$home/.claude/skills/gstack/bin"
printf '%s\n' '#!/usr/bin/env bash' 'GSTACK_RETIRED_SKILLS="investigate health"' >"$home/.claude/skills/gstack/bin/gstack-install-registry.sh"
out="$(printf '{}' | quiet_env HOME="$home" bash "$START" UserPromptSubmit)" || fail "rappel, une compétence retirée"
printf '%s' "$out" | field additionalContext | grep -q 'GSTACK_INCOMPLET : [^.]*health' || fail "compétence de la table retirée par gstack non signalée"
rm -f "$home/.claude/skills/gstack/bin/gstack-install-registry.sh"
# Regression: G1 (quatrième relecture finale, décision D3 du gérant) — le hook
# pre-push ne compare que le dernier commit envoyé sur chaque branche ; le
# rappel disait « refuse d'envoyer un commit dont le contenu… ».
# Regression: G1 bis (vérification de la quatrième relecture finale) — il disait
# ensuite « le dernier commit envoyé, c'est-à-dire le contenu envoyé », alors
# qu'un commit intermédiaire jamais relu part avec le dernier.
printf '%s' "$out" | field additionalContext | grep -qF "le dernier commit envoyé sur chaque branche ait exactement le contenu d'une relecture review terminée (les commits intermédiaires ne sont pas comparés)" ||
  fail "le rappel ne dit pas que seul le dernier commit envoyé est comparé"
! printf '%s' "$out" | field additionalContext | grep -qF "envoyer un commit dont" || fail "le rappel laisse croire que chaque commit envoyé est comparé"
! printf '%s' "$out" | field additionalContext | grep -qF "contenu envoyé" || fail "le rappel laisse croire que tout le contenu envoyé a été relu"

# 7. Installation existante pour Claude Code, compétences en noms courts ou
#    gstack-* (réglage skill_prefix) : acceptée sans rien relancer.
for skill in review gstack-review; do
  home="$WORK/installe-$skill"; mkdir -p "$home/.claude/skills/gstack/bin"; skill_visible "$home" "$skill"
  out="$(run_auto "$home")" || fail "démarrage ($skill)"
  printf '%s' "$out" | field additionalContext | grep -q "^GSTACK_OK : gstack est installé ($home/.claude/skills/gstack)" || fail "gstack non trouvé avec $skill"
  [ ! -e "$home/setup-args" ] || fail "setup relancé alors que $skill est visible"
  [ "$(run_check "$home")" = "{}" ] || fail "compétences refusées avec $skill"
done
installed="$WORK/installe-review"

# Regression: gstack-install-claude — GSTACK_OK répondait à Claude Code quand
# seule une copie d'un autre agent existait, alors qu'il ne voyait aucune
# compétence (PC où ~/.codex/skills/gstack et ~/.gstack/repos/gstack existaient
# seuls, 6 novembre 2026). Absence signalée, puis installation pour Claude Code
# dans son dossier, sans toucher à la copie de l'autre agent.
for dir in .codex/skills/gstack .gstack/repos/gstack; do
  home="$WORK/autre-agent-${dir//\//_}"; mkdir -p "$home/$dir/bin"
  out="$(run_start "$home")" || fail "démarrage sans installation ($dir)"
  printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "GSTACK_OK avec la seule copie $dir"
  out="$(printf '{}' | quiet_env HOME="$home" bash "$START" UserPromptSubmit)" || fail "rappel ($dir)"
  printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "rappel sans gstack avec la seule copie $dir"
  [ "$(run_check "$home")" = "{}" ] || fail "check-gstack.sh doit garder la résolution officielle ($dir)"
  out="$(run_auto "$home")" || fail "installation ($dir)"
  printf '%s' "$out" | field additionalContext |
    grep -q "^GSTACK_OK : gstack vient d'être installé automatiquement ($home/.claude/skills/gstack)" || fail "pas d'installation pour Claude Code ($dir)"
  [ "$(cat "$home/setup-args")" = "--team" ] || fail "setup en mode équipe attendu ($dir)"
  [ -d "$home/.claude/skills/gstack/bin" ] || fail "gstack absent de ~/.claude/skills ($dir)"
  [ -d "$home/$dir/bin" ] && [ ! -e "$home/$dir/setup" ] || fail "copie de l'autre agent modifiée ($dir)"
  [ "$(run_check "$home")" = "{}" ] || fail "compétences refusées après installation ($dir)"
done
# Dossier gstack sans compétences visibles (setup interrompu) : setup relancé sur place.
home="$WORK/sans-competences"; mkdir -p "$home/.claude/skills"
git clone -q "$FAKE" "$home/.claude/skills/gstack" 2>/dev/null || fail "clone sans compétences"
out="$(run_auto "$home")" || fail "démarrage sans compétences"
printf '%s' "$out" | field additionalContext |
  grep -q "^GSTACK_OK : gstack vient d'être installé automatiquement ($home/.claude/skills/gstack)" || fail "setup non relancé sans compétences"
[ "$(cat "$home/setup-args")" = "--team" ] || fail "setup en mode équipe attendu sans compétences"
# Setup réussi sans compétences visibles : gstack n'est pas prêt pour autant.
home="$WORK/setup-muet"; mkdir -p "$home/source/bin"; printf 'exit 0\n' >"$home/source/setup"
out="$(run_auto "$home" GSTACK_ROOT="$home/source")" || fail "setup muet"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING.*installé mais introuvable' || fail "GSTACK_OK sans compétences"
# L'installateur accepte aussi les noms gstack-* (skill_prefix enregistré par une installation Codex).
home="$WORK/prefixe"; mkdir -p "$home/.claude/skills/gstack/bin"; skill_visible "$home" gstack-review
[ "$(quiet_env HOME="$home" bash "$INSTALL" claude </dev/null)" = "$home/.claude/skills/gstack" ] || fail "gstack-review refusé par l'installateur"
# Réparation ratée d'une copie existante : elle reste en place, pour la session suivante.
home="$WORK/reparation-ratee"; mkdir -p "$home/.claude/skills"
git clone -q "$FAKE" "$home/.claude/skills/gstack" 2>/dev/null || fail "clone à réparer"
run_auto "$home" FAUX_SETUP_ECHEC=1 >/dev/null || fail "réparation ratée : démarrage bloqué"
[ -d "$home/.claude/skills/gstack/bin" ] || fail "copie existante déplacée après un setup en échec"
# Dossier sans bin/, peut-être personnel : gardé à part, même si setup échoue ensuite.
home="$WORK/dossier-perso"; mkdir -p "$home/.claude/skills/gstack" "$home/.gstack"; echo perso >"$home/.claude/skills/gstack/notes.md"
run_auto "$home" FAUX_SETUP_ECHEC=1 >/dev/null || fail "dossier personnel : démarrage bloqué"
grep -q perso "$home"/.gstack/gstack.ancien-*/notes.md || fail "dossier personnel perdu"
# CLAUDE_CONFIG_DIR : le dossier des compétences suit ce réglage, comme setup.
home="$WORK/config"; conf="$home/conf-claude"; mkdir -p "$home/.claude/skills/gstack/bin"; skill_visible "$home"
out="$(run_start "$home" CLAUDE_CONFIG_DIR="$conf")" || fail "CLAUDE_CONFIG_DIR sans installation"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "compétences cherchées hors de CLAUDE_CONFIG_DIR"
out="$(run_auto "$home" CLAUDE_CONFIG_DIR="$conf")" || fail "installation dans CLAUDE_CONFIG_DIR"
printf '%s' "$out" | field additionalContext |
  grep -q "^GSTACK_OK : gstack vient d'être installé automatiquement ($conf/skills/gstack)" || fail "installation hors de CLAUDE_CONFIG_DIR"
# Dossier de compétences créé après le démarrage de Claude Code : le message le dit.
printf '%s' "$out" | field additionalContext | grep -q "Si ses compétences n'apparaissent pas dans cette session, redémarrer l'agent" || fail "redémarrage non signalé après une installation"
# Seule copie de gstack : le garde-fou la reconnaît, sinon il refuserait toute compétence après ce GSTACK_OK.
home="$WORK/config-seule"; conf="$home/conf-claude"; mkdir -p "$home"
run_auto "$home" CLAUDE_CONFIG_DIR="$conf" >/dev/null || fail "installation dans le seul CLAUDE_CONFIG_DIR"
[ ! -e "$home/.claude" ] || fail "gstack installé hors de CLAUDE_CONFIG_DIR"
out="$(printf '%s' '{"tool_name":"Skill"}' | quiet_env HOME="$home" CLAUDE_CONFIG_DIR="$conf" bash "$CHECK" 2>/dev/null)"; code=$?
[ "$code" = 0 ] && [ "$out" = "{}" ] || fail "compétences refusées avec gstack dans CLAUDE_CONFIG_DIR (code $code)"
[ "$(quiet_env HOME="$home" CLAUDE_CONFIG_DIR="$conf" bash "$INSTALL" </dev/null)" = "$conf/skills/gstack" ] || fail "installateur sans argument : CLAUDE_CONFIG_DIR ignoré"
# Sans argument (tout autre agent) : toute copie convient, rien n'est installé.
home="$WORK/autre-agent-sans-argument"; mkdir -p "$home/.cursor/skills/gstack/bin"
[ "$(quiet_env HOME="$home" bash "$INSTALL" </dev/null)" = "$home/.cursor/skills/gstack" ] || fail "copie de l'autre agent ignorée sans argument"
[ ! -e "$home/.claude" ] || fail "installation inutile sans argument"
# Codex garde la résolution officielle, dépôt migré compris.
home="$WORK/codex-migre"; mkdir -p "$home/.gstack/repos/gstack/bin" "$home/.codex/skills/gstack-review"; echo ok >"$home/.codex/skills/gstack-review/SKILL.md"
[ "$(quiet_env HOME="$home" bash "$INSTALL" codex </dev/null)" = "$home/.gstack/repos/gstack" ] || fail "dépôt migré ignoré pour Codex"

# 8. Chemin avec guillemets et barres obliques inverses : JSON toujours valide
#    (noms interdits par Windows : vérifié ailleurs).
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ;;
  *) odd="$WORK/a\"b\\c"; mkdir -p "$odd/.claude/skills/gstack/bin"; skill_visible "$odd"
     run_start "$odd" | field additionalContext | grep -q 'GSTACK_OK' || fail "JSON invalide pour un chemin inhabituel" ;;
esac

# 9. GSTACK_ROOT explicite et événement inconnu ramené à SessionStart.
custom="$WORK/custom"; mkdir -p "$custom/bin"
home="$WORK/racine"; skill_visible "$home"
out="$(printf '{}' | quiet_env HOME="$home" GSTACK_ROOT="$custom" bash "$START" Autre)"
[ "$(printf '%s' "$out" | field hookEventName)" = "SessionStart" ] || fail "événement par défaut"
printf '%s' "$out" | field additionalContext | grep -q "($custom)" || fail "GSTACK_ROOT ignoré"
# GSTACK_ROOT ne dispense pas des compétences : Claude Code n'en verrait aucune.
out="$(run_start "$empty" GSTACK_ROOT="$custom")" || fail "GSTACK_ROOT sans compétences"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "GSTACK_ROOT sans compétences accepté"

# 10. Lancé à la main par un agent dont l'entrée standard reste ouverte : le
#     hook ne l'attend pas (auparavant bloqué jusqu'au délai de l'agent).
# Regression: ISSUE-001 — hook de démarrage bloqué par une entrée standard ouverte
# Found by /review on 2026-09-29
# Report: .gstack/qa-reports/run-20260929T220650Z/qa-report-127.0.0.1-2026-09-29.md
started=$(date +%s)
out="$(quiet_env HOME="$empty" GSTACK_AUTO_INSTALL=0 bash "$START" < <(sleep 20))" || fail "démarrage avec entrée ouverte"
[ $(( $(date +%s) - started )) -lt 10 ] || fail "le hook attend une entrée standard qui ne se ferme pas"
printf '%s' "$out" | field additionalContext | grep -q '^GSTACK_MISSING' || fail "sortie invalide avec entrée ouverte"

# 11b. Hook git pre-push de la porte : installé dans le dépôt du projet,
#      une seule fois, jamais par-dessus un hook étranger ni avec core.hooksPath.
git_q() { git -c init.defaultBranch=main "$@" >/dev/null 2>&1; }
# Regression: T2-4 (seconde relecture) — le contrôle du fichier temporaire
# visait $ROOT/.git/hooks/pre-push.tmp.<PID du test> : ni le bon dépôt, ni le
# PID du hook. On cherche tout pre-push.tmp.* dans les dépôts de test.
no_tmp() { local left; left="$(ls -d "$WORK"/*/.git/hooks/pre-push.tmp.* "$WORK"/*/.githooks/pre-push.tmp.* 2>/dev/null)"
  [ -z "$left" ] || fail "fichier temporaire laissé ($1) : $left"; }
repo="$WORK/projet"; git_q init "$repo" || fail "dépôt de test"
out="$(quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$repo" bash "$START" SessionStart </dev/null)" || fail "démarrage avec projet"
cmp -s "$ROOT/.claude/hooks/pre-push" "$repo/.git/hooks/pre-push" || fail "hook pre-push non installé"
[ -x "$repo/.git/hooks/pre-push" ] || fail "hook pre-push non exécutable"
no_tmp "installation"
# Regression: T2-3 (seconde relecture) — l'heure de modification était
# comparée à la seconde près, dans la même seconde : le contrôle ne voyait
# jamais une réécriture. Le hook est daté de 2001 avant le second démarrage.
touch -d '2001-01-01 12:00' "$repo/.git/hooks/pre-push" || fail "datation du hook"
quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$repo" bash "$START" SessionStart </dev/null >/dev/null || fail "second démarrage avec projet"
[ "$(date -r "$repo/.git/hooks/pre-push" +%Y)" = 2001 ] || fail "hook pre-push réécrit sans raison"
no_tmp "second démarrage"
# Ancienne version de la porte : remplacée, sans fichier temporaire laissé.
printf '#!/bin/sh\n# Porte gstack karafun-plus (ancienne version)\nexit 0\n' >"$repo/.git/hooks/pre-push"
quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$repo" bash "$START" SessionStart </dev/null >/dev/null || fail "mise à jour du hook"
cmp -s "$ROOT/.claude/hooks/pre-push" "$repo/.git/hooks/pre-push" || fail "ancienne porte pre-push non remplacée"
no_tmp "mise à jour"
out="$(quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$repo" bash "$START" UserPromptSubmit </dev/null)" || fail "rappel avec projet"
other="$WORK/projet-etranger"; git_q init "$other"; printf '#!/bin/sh\nexit 0\n' >"$other/.git/hooks/pre-push"
out="$(quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$other" bash "$START" SessionStart </dev/null)" || fail "hook étranger"
grep -q 'exit 0' "$other/.git/hooks/pre-push" && ! grep -q 'Porte gstack' "$other/.git/hooks/pre-push" || fail "hook pre-push étranger écrasé"
printf '%s' "$out" | field additionalContext | grep -q 'un autre hook pre-push existe' || fail "hook étranger non signalé"
paths="$WORK/projet-hookspath"; git_q init "$paths"; git -C "$paths" config core.hooksPath .githooks
out="$(quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$paths" bash "$START" SessionStart </dev/null)" || fail "core.hooksPath"
[ ! -e "$paths/.git/hooks/pre-push" ] && [ ! -e "$paths/.githooks/pre-push" ] || fail "core.hooksPath ignoré"
printf '%s' "$out" | field additionalContext | grep -q 'core.hooksPath est réglé' || fail "core.hooksPath non signalé"
quiet_env HOME="$installed" bash "$START" SessionStart </dev/null >/dev/null || fail "démarrage sans projet"
# Regression: CI Windows de la PR #15 (relecture adverse) — un poste Windows
# qui avait extrait la branche avant la règle eol=lf de .gitattributes garde
# un hook pre-push en CRLF (git ne réécrit pas un fichier inchangé) : bash le
# refuse (« exit 0\r ») et tout envoi, même tapé à la main, échouait.
# L'installateur copie le hook sans retours chariot et répare une copie
# installée en CRLF, sans la réécrire ensuite à chaque démarrage.
crlf="$WORK/hooks-crlf"; cp -R "$ROOT/.claude/hooks" "$crlf" || fail "copie des hooks"
sed 's/$/\r/' "$ROOT/.claude/hooks/pre-push" >"$crlf/pre-push"
fixed="$WORK/projet-crlf"; git_q init "$fixed" || fail "dépôt de test CRLF"
sed 's/$/\r/' "$ROOT/.claude/hooks/pre-push" >"$fixed/.git/hooks/pre-push"
quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$fixed" bash "$crlf/gstack-session-start.sh" SessionStart </dev/null >/dev/null ||
  fail "démarrage avec un hook source en CRLF"
cmp -s "$ROOT/.claude/hooks/pre-push" "$fixed/.git/hooks/pre-push" || fail "hook pre-push installé ou laissé en CRLF"
touch -d '2001-01-01 12:00' "$fixed/.git/hooks/pre-push" || fail "datation du hook CRLF"
quiet_env HOME="$installed" CLAUDE_PROJECT_DIR="$fixed" bash "$crlf/gstack-session-start.sh" SessionStart </dev/null >/dev/null ||
  fail "second démarrage avec un hook source en CRLF"
[ "$(date -r "$fixed/.git/hooks/pre-push" +%Y)" = 2001 ] || fail "hook pre-push réécrit à chaque démarrage depuis une source en CRLF"
no_tmp "fin"

# 11. Les réglages du projet enregistrent les trois hooks, avec un délai qui
#     laisse le temps d'installer gstack.
SETTINGS="$ROOT/.claude/settings.json"
command -v cygpath >/dev/null 2>&1 && SETTINGS="$(cygpath -w "$SETTINGS")"
node -e '
const s = require(process.argv[1]);
const start = s.hooks.SessionStart?.[0]?.hooks?.[0] || {};
const prompt = s.hooks.UserPromptSubmit?.[0]?.hooks?.[0]?.command || "";
const pre = s.hooks.PreToolUse?.find(e => e.matcher === "Skill")?.hooks?.[0]?.command || "";
if (!/gstack-session-start\.sh"? SessionStart$/.test(start.command || "") || !(start.timeout >= 300)) process.exit(1);
if (!/gstack-session-start\.sh"? UserPromptSubmit$/.test(prompt) || !pre.includes("check-gstack.sh")) process.exit(1);
' "$SETTINGS" || fail "hooks absents ou délai trop court dans .claude/settings.json"

echo "Hooks gstack Claude Code : installation automatique au démarrage, table de routage, hook pre-push installé sans écraser l'existant, refus des compétences sans gstack OK"
