# Charte visuelle

Ce qui fait que les pages se ressemblent et se lisent dans un bar sombre. Les valeurs sont dans [public/app.css](public/app.css), commun à toutes les pages ; ce qui ne sert qu'à une page est dans son `<style>`. Ici : quelle forme prendre, et pourquoi.

## Qui regarde l'écran

- **Un chanteur**, debout, un téléphone à la main, luminosité basse, dans le bruit. Une seule chose à faire par écran, et elle se voit sans lire.
- **Le bar**, sur un PC, une tablette ou un téléphone, entre deux commandes. Il cherche trois choses : qui chante, qui vient, ce qui demande un geste.
- **Un enfant de 5 ans doit comprendre** (demande du gérant) : des mots de tous les jours, une phrase, un bouton.

## Couleurs

Thème sombre partout. Seules les statistiques ont aussi un thème clair (`public/stats.html`), et les QR s'impriment sur du blanc.

| Variable | Valeur | Sert à | Contraste sur `--surface` |
|---|---|---|---|
| `--bg` | `#0f0d1a` | fond de la page ; texte posé sur une couleur vive | |
| `--surface` | `#1a1730` | cartes et fenêtres | |
| `--surface-2` | `#231f3d` | boutons, carte dans une carte | |
| `--line` | `#2f2a52` | bordures ; ne dit jamais rien à elle seule | 1,3 |
| `--text` | `#f4f1ff` | texte | 15,6 |
| `--muted` | `#a9a3c7` | détail, jamais une consigne | 7,2 |
| `--accent` | `#ff4fa3` | l'action principale, la personne sur scène | 5,7 |
| `--accent-2` | `#7c5cff` | onglet ouvert, champ actif, repère ; pas pour une phrase | 4,0 |
| `--ok` | `#3ddc97` | fait, connecté, confirmé | 9,8 |
| `--warn` | `#ffb020` | à regarder, sans urgence | 9,5 |
| `--bad` | `#ff5d6c` | refus, panne, suppression | 5,8 |

- **Un texte a au moins 4,5:1.** Sur le rose, il s'écrit en `var(--bg)` : 6,3:1, contre 3,0:1 en blanc. Le gérant l'a choisi le 25 décembre 2026 pour les boutons principaux ; « En cours », la pastille d'onglet et les infos urgentes suivent la même règle.
- **Exception connue** : le texte blanc sur le violet d'un choix appuyé n'a que 4,3:1. Un texte sombre n'y ferait guère mieux (4,4:1).
- **Une couleur n'est jamais seule** à dire quelque chose : un mot ou un signe l'accompagne (« trop long », ⚠).

## Texte et formes

- **Police** : celle du téléphone ou du PC (`system-ui`). Rien à télécharger, donc rien qui saute à l'affichage.
- **Tailles** : 16 px pour lire et pour saisir (en dessous, un iPhone zoome sur le champ), 14 px (`.small`) pour une précision, 12 px (`.tiny`) pour un détail.
- **Arrondis** : 16 px pour une carte (`--radius`), 12 px pour un bouton ou un champ, 20 px pour une fenêtre du téléphone, ronds pour les pastilles.
- **Espaces** : 16 px dans une carte, 12 px entre deux cartes, 8 à 10 px entre deux boutons.

## Boutons

| Classe | Quand la prendre |
|---|---|
| `.btn.primary` | l'action de l'écran ; une seule par carte |
| `.btn` | une autre action |
| `.btn.ghost` | une action discrète : « Annuler », « Plus tard » |
| `.btn.danger` | efface ou retire ; demande toujours une confirmation |
| `.btn.small` | dans une ligne de liste |
| `.link-btn` | un détour rare, dans une phrase |

- Un bouton se nomme par un verbe, ou par ce qu'il ouvre. Le même geste porte le même nom sur toutes les pages.
- Une nouvelle commande du téléphone fait 44 px de haut au moins, 56 px quand elle répond à une demande. Les plus petites, déjà là, restent : le gérant l'a décidé le 20 décembre 2026.
- Un bouton qui attend une réponse du serveur se désactive ; il ne disparaît pas.

## Dire quelque chose : quelle forme prendre

| Forme | Quand | Exemple |
|---|---|---|
| `.attention` | une demande attend une réponse : elle passe devant tout | « Je suis là », une invitation |
| `.info-item` | à ne pas rater : en haut de l'écran jusqu'à ce qu'on le ferme ; `.hot` si c'est urgent | un duo refusé, une Battle lancée |
| `.notice` | une explication, à côté de ce qu'elle concerne | « Le bar doit d'abord indiquer… » |
| `.toast` | la suite d'un geste, 4 secondes | « Chanson ajoutée à la liste. » |
| `.staff-alert` | le bar doit savoir ou agir ; `.info` s'il n'a rien à faire | KaraFun fermé |
| `.badge`, `.pill` | un état, en un ou deux mots | « 1re fois » |

Un message ne couvre jamais le bouton qu'on vient d'utiliser, et une erreur dit quoi faire.

## Fenêtres, focus et défilement

- **Couches de la page des chanteurs**, de bas en haut : en-tête, infos (`.info-bar`), fiche (`.sheet`), demande (`.attention`), message (`.toast`).
- **À l'ouverture**, le focus va au premier champ ou bouton de la fiche. **À la fermeture**, il revient au bouton touché, même si la liste a été redessinée.
- **La page ne bouge pas** derrière une fenêtre ouverte (`body.held`), et se retrouve au même endroit ensuite. Le bouton Retour du téléphone ferme la fiche au lieu de quitter la page.
- **Une fenêtre qui se ferme seule** rend le focus sans faire défiler (`preventScroll`).
- **Une liste qui se met à jour seule** garde ce qu'on y fait : focus, ligne dépliée, texte commencé, glisser en cours.

## Largeurs

- **Page des chanteurs** : une colonne, 560 px au plus. Elle se vérifie à 320, 360 et 390 px, sans défilement de côté, avec des prénoms et des titres longs.
- **Page du bar** : grille de 12 colonnes (`.staff-layout`), une carte par rangée sous 1100 px. Sous 900 px, les onglets passent en bas et les actions d'une ligne dans « ⋯ ». Sous 650 px, une ligne de la file ne garde que l'essentiel.
- Un prénom fait jusqu'à 24 caractères, un nom de table 40, un titre bien plus, parfois sans espace : il se coupe ou passe à la ligne, il n'écrase jamais un bouton.

- **Écran de salle** (`public/ecran.html`) : lu à six mètres. `1rem` vaut 100 px en 1920 × 1080 et suit l'écran ; un prénom fait 60 px au moins, sauf très long : il rapetisse d'un tiers au plus, puis prend deux lignes. Il s'adresse à toute la salle : on y dit « vous ». Il se vérifie en 1920 × 1080, 1280 × 720 et debout, avec un duo de longs prénoms.
- **Affiche du karaoké** (`public/affiche.html`) : lue à trois mètres, imprimée avec peu d'encre. Fond blanc, « Karaoké » sur toute la largeur, l'heure en rose, une seule phrase. Ni QR, ni marque, ni décor. Elle se vérifie sans nom, sans logo, avec un nom de 40 caractères et avec plusieurs jours.

## Mouvement et son

Rien ne clignote. Seule une info urgente bat trois fois, et seulement si le téléphone accepte les animations (`prefers-reduced-motion`). Le son et la vibration servent aux demandes qui attendent une réponse, et se coupent.

## Mots

- On dit « tu », au présent, une idée par phrase.
- Chaque texte de la page des chanteurs existe en français et en anglais (`public/client-i18n.js`) ; la page du bar est en français.
- Après un prénom, une tournure sans accord : « Léa a rejoint la table », pas « Léa est inscrit ».
- Un message dit ce qui se passe et quoi faire, sans terme technique.
