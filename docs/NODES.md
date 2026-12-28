# Nœuds de rendu : musique + vidéo (v1.16.0, Mac en v1.17.0)

Un nœud est une machine du réseau local (PC Windows NVIDIA, Mac mini Apple Silicon, …) sur laquelle tourne
l’agent `soundtube-node`. Depuis la **v1.16.0**, il rend aussi la **musique** (même moteur que le CT, identique au
bit près). La **v1.17.0** ajoute le support officiel de **macOS arm64** (VideoToolbox).

## 1. Capacité musicale

L’agent 1.16.0 embarque une copie exacte du moteur audio du CT : `core/engine/*.js` + `core/titles.js` + `core/ENGINE.json`.
Il annonce dans `/health` :

```json
"audio": { "ok": true, "protocol": 1, "engine": { "version": "1.16.0", "hash": "696de0f4125a", "files": 25 },
           "samples": { "hash": "0013948721dbfbcb", "files": 894 }, "slots": 1, "running": 0, "queued": 0, "node": "v24.22.1" }
```

- **Empreinte du moteur** (`hash`) : SHA-256 des 24 fichiers `engine/*.js` et de `titles.js`, dans un ordre fixe.
  Le CT calcule la même chose sur `src/`.
- **Samples** : le CT envoie les 894 échantillons (147 Mo, FLAC 44,1 kHz) au premier rendu musical. L’envoi est
  vérifié par SHA-1, n’a lieu qu’une fois et reprend sur les fichiers manquants. Ils sont stockés dans `work/samples` sous le dossier d’installation
  (`C:\ProgramData\soundtube-node\…` ou `~/Library/Application Support/soundtube-node/…`).
- **Ce que rend le PC** : WAV, MIDI et ZIP MIDI. Le CT encode le MP3 à partir du WAV reçu, avec les mêmes réglages
  qu’en local, et calcule la forme d’onde et les métadonnées comme d’habitude. Chaque fichier téléchargé est vérifié
  par SHA-256.

## 2. Contrôle du moteur (refus en cas de différence)

Trois contrôles, du plus simple au plus fin :

1. **Protocole** : un agent ancien (spec vidéo 1, sans `audio`) est refusé avec le message
   « version d’agent incompatible ». Il faut réinstaller l’agent 1.16.0.
2. **Empreinte du moteur** : si le hash du PC diffère de celui du CT, le PC refuse le job (HTTP 409) :
   « Moteur différent : agent 1.16.0 (…), CT … (…). Réinstaller l’agent fourni avec cette version de soundtube. »
   Le CT ne lui envoie alors plus rien. Admin affiche la raison et le morceau est rendu sur le CT.
3. **Empreinte de rendu** : avant le premier morceau, le PC rend un morceau de référence (cinématique, 20 s,
   graine 1160). Le CT compare son WAV au sien, au bit près. Ce contrôle est refait si le moteur, les samples ou la
   version de Node du PC changent. Il couvre le cas où Windows ferait tourner un autre Node/V8. En cas d’écart, la
   musique est refusée sur ce nœud (« empreinte de rendu différente »). Le bouton **Vérifier** d’Admin relance ce
   contrôle à la main.

## 3. Règles de routage (musique)

| Cas | Où | Raison affichée |
|---|---|---|
| Option combinée cochée | PC capable, quelle que soit la durée | `combo` |
| Durée ≥ seuil (15 min par défaut) | PC capable en priorité | `long` |
| Durée < seuil | CT | `court` |
| Durée < seuil mais CT saturé (tous ses rendus occupés) | PC capable **libre** | `sature` |
| CT saturé et PC occupé | attente | — |
| Aucun PC capable | CT | `long-sans-pc` / `combo-sans-pc` |
| PC en panne pendant le rendu | CT, en tête de file | `fallback` |

- Un **PC capable** est : en ligne, activé, avec la musique autorisée dans Admin, agent 1.16.0, même moteur que le
  CT et empreinte de rendu identique.
- **Seuil global** : Admin › Répartition › « Musique sur le PC à partir de … min » (1 à 360 min, 15 par défaut).
  API : `PUT /api/admin/render {"audioMinSec": 900}`.
- **Interrupteur par nœud** : case « Musique » dans la ligne du nœud. Décochée, le PC fait seulement la vidéo.
  API : `PATCH /api/admin/nodes/{id} {"audio": false}`.
- **Panne** : si le PC ne répond plus (3 essais) ou renvoie une erreur, le CT reprend le morceau depuis le début, en
  tête de file. Le statut du job affiche « Nœud en panne : rendu repris sur le CT (…) », puis
  « Repris sur le CT (PC en panne) — … ». `meta.render.fallback` garde la raison. Rien n’est perdu : les fichiers
  partiels sont supprimés.
- Chaque morceau garde `meta.render = { where: 'node'|'ct', node, reason, combo, fallback, ms }`. Le `manifest.json`
  du ZIP le recopie dans `render`.

## 4. Option combinée « Faire la musique et la vidéo en même temps sur le PC Windows »

Elle se trouve dans le formulaire Générer, juste sous « Préparer le ZIP complet ». Elle est décochée par défaut et
mémorisée dans le navigateur.

Quand elle est cochée :

1. la musique part sur le PC, même pour un morceau court ;
2. **dès que le mix existe sur le PC**, la vidéo longue y démarre. Elle réutilise le WAV déjà présent sur le PC (lien
   dur, sans renvoi des Go de WAV), pendant que le CT récupère les fichiers et encode le MP3 ;
3. le ZIP complet (vidéo, mix MP3 + WAV, morceaux, MIDI, samples, manifest.json, LISEZMOI.txt) est construit
   automatiquement. Un lien « Télécharger le ZIP » apparaît sous le formulaire, sans clic de plus. L’option force
   le ZIP même si « Préparer le ZIP complet » n’est pas coché.

Conséquences (rappelées dans Admin › Répartition) :

- le PC est occupé par ce morceau (musique puis vidéo) ;
- s’il n’y a pas de PC capable, tout se passe sur le CT comme sans l’option ;
- **panne pendant la musique** : repli sur le CT (voir plus haut), puis vidéo par la file habituelle ;
- **panne pendant la vidéo** : la vidéo est écrite en `.part` puis renommée, donc aucune vidéo tronquée n’est
  jamais prise. Elle repart par la file vidéo habituelle (autre nœud ou CT) dès que le morceau est terminé. Le ZIP
  n’est construit qu’après, et un ZIP déjà construit n’est jamais modifié.

## 5. Admin

Par nœud :

- ligne « Musique : oui / non » avec la raison, le moteur (version · hash), l’état des samples, la version de Node,
  l’empreinte vérifiée et les rendus en cours ;
- cases **Actif** et **Musique**, et boutons **Détail** (historique des 12 derniers rendus de ce nœud : quand, type,
  morceau, résultat, durée) et **Vérifier** ;
- en bas de Répartition : « Où ont tourné les derniers rendus » (CT et nœuds, 30 derniers). L’historique est gardé
  dans `data/render-history.json` (300 entrées).

## 6. Réinstallation de l’agent Windows (1.16.0+, zip 1.21.4 recommandé)

Le protocole vidéo passe en version 2 et la musique demande `core/`. **Un agent 1.15 ou plus ancien reste utilisable
pour la vidéo seulement** : Admin affiche « agent 1.15.0 : rend la vidéo seulement (réinstaller l’agent 1.16.0) ».

Sur le PC Windows, dans PowerShell **en administrateur** :

```powershell
Expand-Archive "$env:USERPROFILE\Downloads\soundtube-node-agent-1.21.4-windows.zip" -DestinationPath "$env:USERPROFILE\Downloads\st-agent" -Force
cd "$env:USERPROFILE\Downloads\st-agent\soundtube-node-agent-1.21.4"
Set-ExecutionPolicy -Scope Process Bypass -Force
.\install-windows.ps1
```

- Le script arrête l’ancienne tâche, remplace les fichiers et `core\`, conserve `config.json` (jeton, slots), ajoute
  `audio`, `audioSlots` et `samplesDir`, puis redémarre.
- À la fin, il affiche « musique : oui — moteur 1.19.0 · <hash affiché> ». Ce hash doit être identique à celui affiché
  dans Admin › Répartition (« Moteur du CT »).
- Options : `-NoAudio` (vidéo seulement), `-AudioSlots 2` (deux morceaux en parallèle, 1 par défaut ; chaque rendu
  utilise environ 1 cœur et 0,5 à 1,5 Go de RAM).
- Dans Admin, cliquer sur **Tester tout**, puis sur **Vérifier** sur la ligne du PC. Le premier rendu envoie les
  samples (147 Mo, environ 15 s en gigabit).

Construire le zip depuis le CT : `sh tools/build-node-agent.sh` (vérifie que l’empreinte de `core/` est égale à
celle du CT).


## 6bis. macOS Apple Silicon (v1.17.0)

### Installation

```bash
cd ~/Downloads/soundtube-node-agent-1.21.4
chmod +x install-macos.sh uninstall-macos.sh
./install-macos.sh                         # utilisateur, pas de sudo
./install-macos.sh --generate-token        # avec jeton
./install-macos.sh --no-audio              # vidéo seulement
./install-macos.sh --audio-slots 2
./install-macos.sh --system                # LaunchDaemon : sudo obligatoire
```

- **Dossier** : `~/Library/Application Support/soundtube-node` (défaut) ou `/usr/local/soundtube-node` (`--system`).
- **Node** : majeure **24** (alignée sur le CT). Homebrew : `brew install node@24`. Sans Homebrew :
  pkg arm64 sur https://nodejs.org, puis `./install-macos.sh --skip-brew`.
- **ffmpeg** : `brew install ffmpeg` (VideoToolbox est compilé dedans sur macOS).
- **launchd** :
  - **LaunchAgent** (défaut) : démarre à l’ouverture de session, `KeepAlive`, **pas de sudo**. Adapté à un
    Mac mini avec ouverture de session automatique.
  - **LaunchDaemon** (`--system`) : démarre au boot **sans session** ; sudo pour `/Library/LaunchDaemons` et
    `/usr/local`. VideoToolbox fonctionne hors session sur Apple Silicon récent.
- **Journaux** : `agent.log` (rotation à 5 Mo), `agent.launchd.out.log`, `agent.launchd.err.log`.

### Pare-feu

Le pare-feu « Pare-feu » des Réglages Système est **par application**. Au premier `listen` sur 8765, macOS demande
d’autoriser `node` : choisissez **Autoriser**. Pour forcer :

```bash
sudo /usr/libexec/ApplicationFirewall/socketfilterfw --add "$(which node)"
sudo /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp "$(which node)"
```

Il n’y a **pas** d’équivalent simple à `-AllowFrom` (CIDR). Le **jeton** reste le contrôle d’accès. Option avancée
`pf` (sudo, risque de couper le réseau si mal écrit) : voir le message affiché par `install-macos.sh --allow-from …`.

### Réseau multi-sous-réseaux

Exemple : CT en `10.0.0.x`, PC Windows en `10.0.1.x` (routé), Mac sur un troisième sous-réseau.

1. La **découverte UDP** (port 47811) reste en général **dans le sous-réseau** : le bouton « Rechercher sur le
   réseau » peut ne rien trouver.
2. Dans Admin → Nœuds → **Ajouter** : `http://<IP-du-Mac>:8765` (+ jeton si défini). Même chose pour le PC.
3. Vérifier le routage : depuis le CT, `curl http://<IP-du-Mac>:8765/health` doit répondre.

### Désinstallation

```bash
./uninstall-macos.sh              # LaunchAgent + dossier utilisateur
./uninstall-macos.sh --keep-files # garde config et journaux
./uninstall-macos.sh --system     # LaunchDaemon (sudo)
```

Node et ffmpeg Homebrew ne sont pas retirés (`brew uninstall node@24 ffmpeg` si besoin).

### Dépannage Mac

| Symptôme | Piste |
|---|---|
| `No such filter: drawtext` (vidéo en échec, < 1.21.3) | `brew install ffmpeg-full` ; voir ci-dessous |
| `VideoToolbox indisponible` | `brew reinstall ffmpeg` ; vérifier `ffmpeg -encoders \| grep videotoolbox` |
| Agent muet après reboot | LaunchAgent = session ouverte ? Sinon `--system` ou ouverture de session auto |
| « Moteur différent » | Réinstaller l’agent fourni avec **cette** version de soundtube (même `ENGINE.json`) |
| Empreinte de rendu différente | Aligner la version de Node sur le CT (`node -v`) |
| Connexion refusée depuis le CT (`ECONNREFUSED`) | Agent non lancé : voir « Nœud Mac Offline » ci-dessous |
| `jeton refusé (401)` | Jetons différents : lire `config.json` (ci-dessous) |
| `NameError: name 'true' is not defined` à l’installation | Zip < 1.21.3 : prendre le zip 1.21.3 |
| Samples jamais reçus | Premier rendu musical depuis le CT ; journal `agent.log` : lignes `[samples]` |

### Nœud Mac « Offline » : diagnostic rapide (v1.21.3)

Le message affiché dans Admin → Nœuds indique la cause :

| Message dans l’Admin | Signification | Que faire |
|---|---|---|
| `connect ECONNREFUSED <IP>:8765` | Le Mac répond, mais **rien n’écoute** sur 8765 : l’agent n’est pas lancé (jamais installé, désinstallé ou planté). | `launchctl print gui/$(id -u)/com.soundtube.node` (ou `sudo launchctl print system/com.soundtube.node` avec `--system`) ; si « Could not find service », (ré)installer avec `install-macos.sh`. Sinon `launchctl kickstart -k …` et lire `agent.launchd.err.log`. |
| `jeton refusé (401)` | L’agent tourne mais son jeton **diffère** de celui saisi dans l’Admin. | Lire le jeton de l’agent (ci-dessous) et le recopier dans le champ « jeton » du nœud, ou réinstaller avec `--token "<jeton de l’Admin>"`. |
| `ETIMEDOUT` / `EHOSTUNREACH` | Le Mac n’est pas joignable (IP changée, routage, pare-feu). | `ipconfig getifaddr en0` sur le Mac ; `curl http://<IP-du-Mac>:8765/health` depuis le CT ; autoriser `node` dans le pare-feu. |

**Lire le jeton de l’agent sur le Mac (sudo inutile, le fichier est en 644)** — le fichier s’appelle `config.json` :

```bash
# installation --system
python3 -c "import json;print(json.load(open('/usr/local/soundtube-node/config.json'))['token'])"
# installation utilisateur (défaut)
python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/Library/Application Support/soundtube-node/config.json')))['token'])"
```

Ne recopiez pas tels quels les textes d’exemple (`LE_JETON_DE_L_ADMIN`, `TON_VRAI_JETON`…) : depuis 1.21.3 l’installateur
le signale. Le plus simple : `./install-macos.sh --system --generate-token --name "Mac-mini"`, puis copier le jeton affiché
(et rappelé avec le chemin de `config.json` en fin d’installation) dans l’Admin.

**Correctif 1.21.3 de `install-macos.sh`** : l’étape « Configuration » échouait avec
`NameError: name 'true' is not defined` (booléens JSON écrits dans du code Python) ; en mode `--system`, `config.json`
dans `/usr/local/soundtube-node` est désormais écrit avec `sudo`. Si vous avez un zip plus ancien, prenez
`soundtube-node-agent-1.21.3-macos.zip` (ou corrigez la copie locale :
`perl -pi -e 's/_JSON="true"/_JSON="True"/g; s/_JSON="false"/_JSON="False"/g; s/^python3 - "\$CFG" <<PY/sudo python3 - "\$CFG" <<PY/' install-macos.sh`).

### Vidéo en échec « No such filter: drawtext » / musique refusée (v1.21.3)

**drawtext** : le `ffmpeg` de Homebrew peut être compilé sans freetype, donc sans le filtre `drawtext` (titres de chapitre
des vidéos). Avant 1.21.3, le rendu échouait avec `ffmpeg code 8 : No such filter: 'drawtext'`. Depuis 1.21.3 :

- l’agent détecte les filtres au démarrage (`agent.mjs --detect` affiche `"drawtext": true/false`, `/health` aussi) ;
- sans drawtext, la vidéo est **rendue quand même, sans les titres de chapitre** (le reste — fond, textes fixes déjà
  rendus en PNG par le CT, spectre, barre de progression — est identique) ; l’historique du nœud l’indique ;
- la carte du nœud dans Admin affiche **« drawtext absent »** ;
- `install-macos.sh` vérifie drawtext, **préfère automatiquement `ffmpeg-full`** s’il est installé, et sinon recommande :

```bash
brew install ffmpeg-full
./install-macos.sh --system --ffmpeg "$(brew --prefix ffmpeg-full)/bin/ffmpeg"
```

**Moteur audio** : la musique n’est envoyée qu’à un agent dont l’empreinte du moteur est **identique** à celle du CT
(Admin → Répartition). Le moteur a changé en 1.21.4 (`22573aa0f775`, kit « Mes samples » ; avant : `7afdf699074e` depuis 1.20.5,
`696de0f4125a` en 1.19.x) : un agent installé depuis un zip plus ancien affiche « Musique : non » / moteur différent.
Réinstaller avec `soundtube-node-agent-1.21.4-macos.zip` (ou `-windows.zip`), dont `core/ENGINE.json` vaut
`{ "version": "1.21.4", "hash": "22573aa0f775" }`. Les morceaux qui utilisent le kit « Mes samples » (samples du NAS)
sont toujours rendus sur le CT : les agents n’ont pas accès au dossier du NAS.

### Ordre vidéo et musique

- **Vidéo** : NVENC (Windows) avant VideoToolbox (Mac) avant libx264. Plusieurs nœuds : le moins chargé du meilleur
  rang gagne (`ENCODER_RANK` dans `render-core.mjs`).
- **Musique** : tout nœud **capable** (même seuil 15 min). En cas d’égalité : **moins chargé**, puis **rendu musical
  le plus rapide** mesuré (moyenne des 8 derniers succès), puis latence réseau.

## 7. API

- `GET /api/admin/nodes` : `nodes[].audio` (capable, reason, enabled, engine, samples, node, verified, audioJobs),
  `nodes[].history`, `audioMinSec`, `engine`, `history`, `ctHistory`.
- `PATCH /api/admin/nodes/{id}` : `{ audio: bool }`. `PUT /api/admin/render` : `{ audioMinSec }`.
- `POST /api/admin/nodes/{id}/verify` : empreinte de rendu, ou 409 avec la raison.
- `POST /api/generate` : `pcCombo: true`.
- Agent : `POST /audio`, `GET /audio/{id}`, `GET /audio/{id}/files/(wav|mid|midzip)`, `DELETE /audio/{id}`,
  `POST /samples/plan`, `PUT /samples/files/*`, `POST /samples/commit` ; `POST /jobs` accepte
  `audioFrom: { job, as }`.

## 8. Limites

- Le **ZIP MIDI** (`…-midi.zip`) n’est pas identique octet pour octet entre deux rendus, même deux rendus sur le CT,
  parce que chaque entrée porte l’heure DOS de création. Les fichiers `.mid` qu’il contient sont identiques. Tous
  les autres fichiers (WAV, MP3, MIDI, métadonnées, forme d’onde) sont identiques au bit près.
- Le PC doit avoir Node ≥ 20. Si sa version de Node donne un rendu différent, l’empreinte le détecte et la musique
  reste sur le CT : il faut alors installer la même version de Node que le CT (`node -v` sur le CT).
- Un morceau long rendu sur le PC renvoie son WAV au CT (≈ 635 Mo par heure). En gigabit, compter environ 6 s par
  heure de musique.

## 9. ACE Music (IA) sur les nœuds — v1.22.0

ACE Music V1 Flash est un moteur de génération musicale par IA, **optionnel** et **réservé à l’administrateur**.
soundtube reste sur le CT (interface, admin, jobs, bibliothèque). La génération ACE tourne sur les nœuds de rendu
existants — le PC Windows (carte NVIDIA) et le Mac mini (Apple Silicon) — qui utilisent leur GPU. Le CT n’exécute pas ACE.

Déroulé :
1. L’admin choisit **ACE Music (IA)** sur la page Créer et décrit le morceau (paroles facultatives, instrumental, durée 5 à 600 s, graine).
2. Le CT choisit un nœud dont l’agent 1.22.0 signale ACE disponible : **PC NVIDIA d’abord, puis Mac**, puis les autres
   (ou le nœud préféré choisi dans Admin › 06d).
3. Le CT envoie description, paroles, durée et graine à l’agent du nœud (`POST /ace`, jeton du nœud).
4. L’agent appelle le service ACE **local à cette machine** (`http://127.0.0.1:23765` ; ACE n’écoute que sur la boucle locale,
   il n’est donc jamais exposé au réseau), suit la génération, récupère le WAV.
5. Le CT récupère le WAV auprès de l’agent, le convertit (WAV 16 bits + MP3), calcule la forme d’onde et range le morceau
   dans la bibliothèque (propriétaire : admin). Vidéo, miniature, textes et ZIP fonctionnent comme pour les autres morceaux.
   Le morceau porte `meta.engine = "ace"` et la description envoyée.

Si aucun nœud n’a ACE disponible, la génération est refusée avec un message qui donne la raison pour chaque nœud.
Il n’y a **pas** de repli silencieux sur le CT. Une option avancée d’Admin › 06d (« service ACE sur le CT lui-même »,
désactivée par défaut) permet d’utiliser un service ACE installé sur le CT ; ce n’est pas le fonctionnement prévu.

### Agent 1.22.0

L’agent 1.22.0 ajoute ACE. Le moteur audio n’a pas changé (même empreinte qu’en 1.21.4) : un agent 1.21.4 continue de
rendre musique et vidéo, mais ne peut pas générer avec ACE (Admin › 06d affiche « agent … sans ACE : réinstaller l’agent 1.22.0 »).

Windows (PowerShell administrateur) :

```powershell
Expand-Archive "$env:USERPROFILE\Downloads\soundtube-node-agent-1.22.0-windows.zip" -DestinationPath "$env:USERPROFILE\Downloads\st-agent" -Force
cd "$env:USERPROFILE\Downloads\st-agent\soundtube-node-agent-1.22.0"
Set-ExecutionPolicy -Scope Process Bypass -Force
.\install-windows.ps1
```

macOS :

```sh
cd ~/Downloads && unzip -o soundtube-node-agent-1.22.0-macos.zip && cd soundtube-node-agent-1.22.0
./install-macos.sh            # ou : sudo ./install-macos.sh --system
```

Le jeton existant est conservé. Réglages facultatifs de `config.json` : `"ace": false` désactive ACE sur ce nœud ;
`"aceUrl"` change l’adresse du service ACE local (défaut `http://127.0.0.1:23765`).

### Installer ACE Music sur le PC Windows

Dans PowerShell (compte utilisateur) :

```powershell
irm https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.ps1 | iex
acemusic service start
acemusic ps
curl.exe -s http://127.0.0.1:23765/api/identity
```

Le programme s’installe dans `%USERPROFILE%\.local\bin`, prépare son environnement Python et télécharge les modèles
(environ 13 Go de disque ; carte NVIDIA à partir de 8 Go de mémoire). La dernière commande doit répondre
`{"service":"acemusic",...}`. La page ACE est sur http://127.0.0.1:23765. Si `acemusic` n’est pas reconnu, utiliser le
chemin complet ou rouvrir PowerShell.

### Installer ACE Music sur le Mac mini (Apple Silicon)

```sh
curl -fsSL https://github.com/ACE-Music/ACE-Music-V1-Flash/releases/latest/download/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
acemusic service start
acemusic ps
curl -s http://127.0.0.1:23765/api/identity
```

Environ 13 Go de disque. ACE utilise la puce Apple (MLX).

Le service ACE doit tourner dans la session de l’utilisateur qui l’a installé ; après un redémarrage de la machine,
relancer `acemusic service start` (ou ouvrir l’application ACE Music) avant de générer.

### Licence et attribution

Le code d’ACE est sous Apache 2.0 ; les **poids** du modèle sont sous la licence communautaire ACE Music v1 Flash.
Proposer ACE à d’autres personnes comme service de génération musicale demande une licence écrite séparée : dans soundtube,
ACE est donc réservé à l’administrateur (les autres comptes et les visiteurs ne peuvent pas le déclencher).
Là où ACE est proposé, le texte « ACE Music » renvoie vers https://acemusic.ai. soundtube ne fournit ni le code ni les poids d’ACE.
