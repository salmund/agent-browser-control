# Journal des versions

Ce qui change à chaque version. La rubrique « Intégrations » dit ce qui est à faire hors du dépôt (assistants
branchés sur ABC, consignes des agents, scripts d'un appareil) : `npm run update` la rappelle dans la notification de chaque
appareil qui franchit la version.

## 0.12.0

- Sessions parallèles : deux sessions ouvertes du même agent (deux fenêtres de Claude Code) ont chacune leur groupe
  d'onglets et leur ligne dans le panneau. Avant, elles partageaient tout : l'une pouvait lire, piloter ou fermer
  (`tabs_cleanup`) les onglets de l'autre. Les onglets d'une session terminée sont listés à part par `tabs_context` et
  reviennent à la session qui agit dessus ; `tabs_cleanup` ne les ferme qu'avec `endedSessions: true`.
- autoCaptcha devient facultatif : sans ce module privé, le démon démarre (il plantait sur tout appareil qui ne l'avait
  pas, et la CI avec lui), `captcha_solve` n'est pas servi et une mise à jour n'est plus refusée.

### Intégrations

- Sessions d'agents déjà ouvertes : leur shim ne s'annonce pas encore, ABC les croit terminées après 30 min sans appel.
  Les relancer une fois.
- Consignes des agents (`SKILL.md`) : rubrique « Plusieurs sessions », recopiée par la mise à jour.

## 0.11.2

- `file_upload` dans une iframe d'une autre origine (processus à part : le fil temporaire du Mode IA de Google,
  sur veil.goog) : le sélecteur de fichiers est intercepté aussi dans la session de l'iframe. Avant, le clic
  ouvrait la boîte native à l'écran et l'outil répondait « n'a pas ouvert de sélecteur de fichiers ».
- `javascript` : option `frame` (« f18 » ou une ref « f18:ref_… » de `read_page`) pour évaluer dans une telle
  iframe, promesses attendues, valeur JSON ; dans les scripts, `js(code, tabId?, frame?)`. `read_page` coupe les
  textes à 300 caractères : c'est le moyen de lire en entier une réponse affichée dans l'iframe.

## 0.11.1

- Scripts (`browser_script`, fonctions d'ABC) : un outil appelé depuis un script confie enfin ses pièces jointes
  au démon. Avant, `saveImage()`, `call("pdf")`, `call("gif_creator")` annonçaient un fichier jamais écrit (texte
  resté à `{path}`), et l'OCR de `read_screen_text`, `download_media` et le HAR de `devtools` restaient sans suite.
- Scripts : `pageFetch(url, …)` (requête avec les cookies de l'onglet), `login(slot)` (connexion par le coffre,
  champs détectés), `click`, `type` et `fill` acceptent un libellé à la place d'une ref ; bac à sable relancé une
  fois s'il a expiré en arrière-plan.
- `credentials_fill` sans `fills` : avec `slot`, détecte seul identifiant, mot de passe et bouton de connexion.
- `get_page_text` signale une relecture identique en boucle (conseille `wait_for`).
- Onglets d'agent : réessai quand Chrome refuse d'éditer la barre d'onglets (onglet tenu par l'utilisateur), et
  une fenêtre réduite le reste à l'ouverture d'un onglet de fond.
- Fonctions : un échec passager (onglet déplacé, bac à sable, déconnexion, arrêt manuel) ne compte plus comme une
  panne de la fonction. Journal : la cause d'un échec de séquence est la ligne d'erreur utile.
- Panneau : bouton « Vider » pour les agents sans onglet ; les agents de test e2e disparaissent après 3 min.

## 0.11.0

- Sessions ouvertes pendant une mise à jour : le shim stdio sert la liste d'outils du démon en service (`/skills`
  renvoie aussi les définitions) et prévient l'agent (`list_changed`) quand la version du démon change. Avant, une
  session démarrée avant la 0.9.0 ne voyait jamais `search`, `read_urls` ni `skill`, et pilotait pas à pas.
- Mise à jour : un poste de développement en avance sur l'origine (commits pas encore poussés) n'est plus refusé
  comme s'il avait divergé ; rien à tirer, et le démon en retard est relancé.

### Intégrations

- Sessions d'agents ouvertes avant cette version (Claude Code, Muse Code, DeepCode) : leur shim est l'ancien,
  qui garde sa liste ; les relancer une fois pour profiter des verbes et du suivi des mises à jour suivantes.

## 0.10.2

- Mise à jour : un dépôt déjà à jour dont le démon tourne encore sur une autre version (commit fait sur place,
  relance oubliée) n'est plus « déjà à jour » : le démon est relancé sur le code du dépôt, et l'extension rechargée
  si celle qui tourne n'est pas à la version du dépôt (même quand git ne voit rien changer dans `extension/`).
- Mise à jour : le verrou npm modifié sur place n'est plus remis à la version du dépôt quand `package.json` est
  modifié lui aussi (version montée sur un poste de développement).

## 0.10.1

- Mise à jour : quand l'extension change et que l'appareil la recharge en relançant son navigateur
  (`extensionParNavigateur`), elle est d'abord rechargée, puis le navigateur relancé. Relancé seul, le navigateur
  garde en cache le code du service worker tant que la version de l'extension ne change pas : un correctif de
  l'extension sans changement de version restait sans effet (et la mise à jour revenait en arrière).

## 0.10.0

- Mise à jour formalisée, la même sur tous les appareils (`docs/mise-a-jour.md`) : `npm run update` en deux
  étapes (le nouveau code se met en place lui-même, l'ancien revient en arrière s'il échoue), profil d'appareil
  (`~/.agent-browser-control/appareil.json`), migrations (`migrations/`), instantané des réglages, attente du
  calme, vérification de tous les outils servis, intégrations recopiées, journal des versions dans la
  notification.
- Fonctions apprises partageables entre appareils : seul compte le fichier `<nom>.js` d'une fonction, une copie
  de conflit de synchronisation (Syncthing) ne remplace donc jamais l'originale.

### Intégrations

- Appareil qui se met à jour seul par son propre script : réduire ce script à l'appel de
  `node scripts/update.ts --auto`, et décrire l'appareil dans `~/.agent-browser-control/appareil.json` (démon,
  navigateur, services à attendre, notification ; exemple dans `docs/mise-a-jour.md`). Ce passage-ci, vers 0.10.0, se
  fait encore par l'ancien script : c'est toujours le code en place qui commence la mise à jour.
- Plusieurs appareils : pour que ce qu'un agent apprend serve partout, synchroniser `~/.agent-browser-control/skills/`
  (en laissant `.anciennes` propre à chacun).
- Autres appareils : rien d'obligatoire (le profil par défaut convient à un ordinateur de bureau) ; pour la mise à
  jour automatique, un minuteur qui lance `npm run update -- --auto`.

## 0.9.0

- Penser en verbes : `search` (web, images, vidéos), `read_urls`, et les fonctions de `skill` (intégrées et
  apprises), servies avant la navigation ; apprendre par défaut (rappels au bon moment, l'API JSON d'abord) ;
  garde-fou des données privées ; `browser_script` avec `args`, `open`, `page`, `wait: "dom"`.

### Intégrations

- Assistant qui filtre les outils d'ABC (liste d'outils permis) : y ajouter `search`, `read_urls` et `skill`
  (actions `run`, `list`, `show`), et le dire dans les consignes de son agent.
- Muse Code, DeepCode, Claude Code : consignes « penser en verbes » et « apprendre par défaut ».
