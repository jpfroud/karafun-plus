#!/usr/bin/env bash
# Hook de Claude Code seul (.claude/settings.json) : il cherche les compétences
# de Claude Code. Tout autre agent lance install-gstack.sh, voir AGENTS.md.
#
#   bash .claude/hooks/gstack-session-start.sh [SessionStart|UserPromptSubmit]
#
# SessionStart : installe gstack s'il manque (install-gstack.sh, demandé par
# l'utilisateur) puis rappelle le parcours obligatoire du projet.
# UserPromptSubmit : à chaque demande, sans rien installer, donne la table de
# routage des commandes gstack et exige d'annoncer celle qui est choisie (sur
# le modèle de RetroGemini). Ne bloque jamais l'agent (code de sortie 0) : les
# blocages viennent de check-gstack.sh (compétences refusées sans gstack) et de
# gstack-gate.js (modification sans compétence gstack, envoi sans relecture).

EVENT="${1:-SessionStart}"
case "$EVENT" in SessionStart|UserPromptSubmit) ;; *) EVENT=SessionStart ;; esac

# Le JSON de l'événement (entrée standard) n'est pas lu : un agent qui lance
# ce script sans fermer son entrée le bloquerait jusqu'à son délai.

HOOKS_DIR="$(cd "$(dirname "$0")" && pwd)"

# Même résolution que install-gstack.sh claude : Claude Code ne lit que ses
# propres compétences. La copie d'un autre agent (~/.codex/skills/gstack,
# ~/.gstack/repos/gstack après sa migration…) ne lui en donne aucune, et elles
# restent exigées même quand GSTACK_ROOT désigne la source.
CLAUDE_SKILLS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"
GSTACK_DIR=""
for candidate in "${GSTACK_ROOT:-}" "$CLAUDE_SKILLS/gstack"; do
  if [ -z "$GSTACK_DIR" ] && [ -n "$candidate" ] && [ -d "$candidate/bin" ]; then
    GSTACK_DIR="$candidate"
  fi
done
if [ ! -f "$CLAUDE_SKILLS/gstack-review/SKILL.md" ] && [ ! -f "$CLAUDE_SKILLS/review/SKILL.md" ]; then
  GSTACK_DIR=""
fi

# Installation lancée par une autre session et pas encore finie : bin/ existe
# déjà, mais gstack n'est prêt qu'à la fin de setup. install-gstack.sh attend
# alors son verrou (même chemin et même délai de péremption).
LOCK="$HOME/.gstack/installation-auto.lock"
in_progress() { [ -d "$LOCK" ] && [ -z "$(find "$LOCK" -maxdepth 0 -mmin +15 2>/dev/null)" ]; }

INSTALLED=""
REASON=""
if [ "$EVENT" = SessionStart ] && { [ -z "$GSTACK_DIR" ] || in_progress; }; then
  ERRORS="$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/gstack-installation-$$")"
  GSTACK_DIR="$(bash "$HOOKS_DIR/install-gstack.sh" claude 2>"$ERRORS" </dev/null | tail -n 1)"
  REASON="$(tail -n 1 "$ERRORS" 2>/dev/null)"
  rm -f "$ERRORS"
  [ -n "$GSTACK_DIR" ] && [ -d "$GSTACK_DIR/bin" ] && INSTALLED=1 || GSTACK_DIR=""
fi

# Session web : gstack se sert du Chromium déjà installé.
CHROMIUM="${PLAYWRIGHT_BROWSERS_PATH:-/opt/pw-browsers}/chromium"
if [ "$EVENT" = SessionStart ] && [ "${CLAUDE_CODE_REMOTE:-}" = true ] && [ -n "${CLAUDE_ENV_FILE:-}" ] &&
   [ -z "${GSTACK_CHROMIUM_PATH:-}" ] && [ -x "$CHROMIUM" ]; then
  printf 'export GSTACK_CHROMIUM_PATH=%q\n' "$CHROMIUM" >>"$CLAUDE_ENV_FILE"
fi

# Statistiques d'usage de gstack : l'utilisateur a répondu non le 1er décembre
# 2026 et demandé qu'on s'en souvienne. Une session web part d'un conteneur
# neuf, où gstack reposerait la question : la réponse est donnée ici. Une
# réponse déjà notée sur ce poste (marqueur .telemetry-prompted) reste.
if [ "$EVENT" = SessionStart ] && [ -n "$GSTACK_DIR" ]; then
  GSTACK_STATE="$("$GSTACK_DIR/bin/gstack-paths" --get GSTACK_STATE_ROOT 2>/dev/null)"
  GSTACK_STATE="${GSTACK_STATE:-${GSTACK_STATE_ROOT:-${GSTACK_HOME:-${GSTACK_STATE_DIR:-$HOME/.gstack}}}}"
  if [ ! -e "$GSTACK_STATE/.telemetry-prompted" ] &&
     "$GSTACK_DIR/bin/gstack-config" set telemetry off </dev/null >/dev/null 2>&1; then
    mkdir -p "$GSTACK_STATE" && touch "$GSTACK_STATE/.telemetry-prompted"
  fi
fi

# Table de routage : courte, elle est ajoutée à chaque demande.
# Défaut : gstack 1.98 a retiré investigate (GST-1717) ; sa règle « Failures »
# (contrôle de la cause, sinon test ciblé qui échoue d'abord) puis build-check
# (verify, renommé par gstack 1.103, #4593).
ROUTING="Avant d'agir, choisir la commande gstack adaptée à cette demande, l'annoncer en une ligne et la lancer avec l'outil Skill : défaut signalé ou « pourquoi X » → build-check (un contrôle en lecture de la cause ; si elle reste floue, un test ciblé qui échoue avant toute modification ; puis la correction de la cause et build-check jusqu'au vert) ; fonctionnalité à préciser → spec (plan à challenger → plan-eng-review) ; parcours dans l'application → qa (qa-only pour un simple constat) ; modification écrite, avant commit, push ou PR → review ; sécurité → une demande ordinaire d’audit de sécurité (gstack 1.104 a retiré cso) ; état du code → health ; documentation après un changement → document-release. Si aucune ne convient (simple question), écrire « aucune commande gstack : <raison> » ; ne jamais passer ce choix sous silence. Les hooks refusent toute modification du dépôt tant qu'aucune compétence gstack n'a été lancée dans la session, et le hook git pre-push exige que le dernier commit envoyé sur chaque branche ait exactement le contenu d'une relecture review terminée (les commits intermédiaires ne sont pas comparés)."
# Hook git pre-push de la porte gstack : contrôle des envois lancés par Claude
# Code. Installé seulement dans le dépôt du projet (CLAUDE_PROJECT_DIR), jamais
# par-dessus un hook pre-push étranger ni quand core.hooksPath est réglé.
PRE_PUSH_NOTE=""
install_pre_push() {
  local project="${CLAUDE_PROJECT_DIR:-}" common hooks target
  [ -n "$project" ] && [ -f "$HOOKS_DIR/pre-push" ] || return 0
  common="$(git -C "$project" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 0
  if [ -n "$(git -C "$project" config --get core.hooksPath 2>/dev/null)" ]; then
    PRE_PUSH_NOTE="Porte gstack : core.hooksPath est réglé, le contrôle des envois (hook pre-push) n'est pas installé."
    return 0
  fi
  hooks="$common/hooks"; target="$hooks/pre-push"
  if [ -e "$target" ] && ! grep -q 'Porte gstack karafun-plus' "$target" 2>/dev/null; then
    PRE_PUSH_NOTE="Porte gstack : un autre hook pre-push existe déjà, le contrôle des envois n'est pas installé."
    return 0
  fi
  # Copie sans retours chariot : un poste Windows qui avait extrait le hook
  # avant la règle eol=lf de .gitattributes le garde en CRLF, que bash refuse.
  tr -d '\r' <"$HOOKS_DIR/pre-push" | cmp -s - "$target" 2>/dev/null && return 0
  if ! { mkdir -p "$hooks" && tr -d '\r' <"$HOOKS_DIR/pre-push" >"$target.tmp.$$" && chmod +x "$target.tmp.$$" && mv -f "$target.tmp.$$" "$target"; }; then
    rm -f "$target.tmp.$$"
    PRE_PUSH_NOTE="Porte gstack : installation du hook pre-push impossible ($target)."
  fi
}
[ "$EVENT" = SessionStart ] && install_pre_push

RULES="Parcours obligatoire du projet : build-check pour un défaut (test ciblé d'abord), qa pour les parcours navigateur, review avant livraison. Après toute modification de la file, des duos, des présences ou des tables : node test/run-offline.js, puis consigner le résultat dans RAPPORT-TEST.md."
RETRY="L'utilisateur a donné son accord : pour réessayer, lancer bash .claude/hooks/install-gstack.sh claude puis redémarrer l'agent. En attendant, faire les vérifications équivalentes et ne jamais prétendre avoir exécuté une compétence."
if [ "$EVENT" = UserPromptSubmit ]; then
  if [ -n "$GSTACK_DIR" ]; then
    MESSAGE="gstack : $ROUTING $RULES"
  else
    MESSAGE="GSTACK_MISSING : gstack est obligatoire mais pas installé. Le dire à l'utilisateur avant tout changement de code. $RETRY $RULES"
  fi
elif [ -n "$INSTALLED" ]; then
  # Claude Code ne surveille pas un dossier de compétences créé après son démarrage.
  MESSAGE="GSTACK_OK : gstack vient d'être installé automatiquement ($GSTACK_DIR). Si ses compétences n'apparaissent pas dans cette session, redémarrer l'agent. $ROUTING $RULES"
elif [ -n "$GSTACK_DIR" ]; then
  MESSAGE="GSTACK_OK : gstack est installé ($GSTACK_DIR). $ROUTING $RULES"
else
  MESSAGE="GSTACK_MISSING : gstack est obligatoire dans ce dépôt et son installation automatique a échoué : ${REASON:-raison inconnue}. Le dire tout de suite à l'utilisateur, avant tout changement de code. $RETRY $RULES"
fi

# Compétences de la table de routage absentes de gstack : une mise à jour
# automatique (mode équipe, en arrière-plan au démarrage) peut en retirer une,
# comme investigate en 1.98, alors que la session la liste encore. Même test
# que la porte (gstack-gate.js) : <gstack>/<compétence>/SKILL.md, et la
# compétence absente de la liste GSTACK_RETIRED_SKILLS de gstack (une
# compétence retirée peut garder son dossier, comme plan-eng-review en 1.98,
# revenu en 1.99.5).
ROUTED_SKILLS="build-check spec plan-eng-review qa qa-only review health document-release"
MISSING_SKILLS=""
if [ -n "$GSTACK_DIR" ]; then
  RETIRED_SKILLS="$(sed -n 's/^GSTACK_RETIRED_SKILLS="\(.*\)"$/\1/p' "$GSTACK_DIR/bin/gstack-install-registry.sh" 2>/dev/null | head -n 1)"
  for skill in $ROUTED_SKILLS; do
    case " $RETIRED_SKILLS " in *" $skill "*) retired=1 ;; *) retired="" ;; esac
    if [ -n "$retired" ] || [ ! -f "$GSTACK_DIR/$skill/SKILL.md" ]; then
      MISSING_SKILLS="${MISSING_SKILLS:+$MISSING_SKILLS, }$skill"
    fi
  done
fi
[ -n "$MISSING_SKILLS" ] && MESSAGE="$MESSAGE GSTACK_INCOMPLET : compétences de la table de routage absentes de gstack ($MISSING_SKILLS). Ne pas les invoquer ; le dire à l'utilisateur et faire la vérification équivalente. Si gstack vient de se mettre à jour, adapter la table de routage du projet (hooks, CLAUDE.md, AGENTS.md)."

[ -n "$PRE_PUSH_NOTE" ] && MESSAGE="$MESSAGE $PRE_PUSH_NOTE"

json_escape() {
  local text="$1"
  text="${text//\\/\\\\}"
  text="${text//\"/\\\"}"
  text="${text//$'\n'/ }"
  text="${text//$'\r'/ }"
  text="${text//$'\t'/ }"
  printf '%s' "$text"
}

printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}\n' \
  "$EVENT" "$(json_escape "$MESSAGE")"
exit 0
