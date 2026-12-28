<!-- v1.20.5 routes: / home, /studio studio -->
# Manuel utilisateur — soundtube 1.22.0

L’interface web est en **français** et en **anglais** (**FR | EN** dans la barre du haut). Le choix est stocké dans le navigateur (`localStorage` + cookie `soundtube_ui_lang`). La génération des titres / descriptions / tags YouTube (FR+EN) est **indépendante** de la langue d’interface (`/api/youtube/lang`).

## Pages

| Chemin | Libellé | Rôle |
|---|---|---|
| `/accueil` | Accueil | Entrée |
| `/demarrer` | Démarrer | Visite guidée + premiers réglages |
| `/styles` | Styles | Catalogue |
| `/styles/<id>` | Fiche de style | Texte issu de `docs/STYLES.md`, préréglage → génération |
| `/` | Studio | Créer, bibliothèque, panneau YouTube |
| `/admin` | Admin | Nœuds, répartition, IA, YouTube, animations, directeur, veille, marque |
| `/docs` | API | Interface OpenAPI |

## 1. Studio — Créer

Libellés tels qu’affichés en français :

1. **Style** — l’un des 11 styles (voir `docs/STYLES.md`).
2. **Durée** — secondes ; préréglage 15 min (= 900 s) ; plafond `SOUNDTUBE_MAX_DURATION` (défaut 14400 = 4 h).
3. **Tempo**, **Tonalité**, **Gamme / mode**, **Ambiance** — Auto possible.
4. **Variante** — sous-styles (lo-fi, French Touch, hip-hop, DnB…).
5. **Fond sonore** — synthétisé + volume.
6. **Variation** — Faible / Moyenne / Forte / Maximale (Moyenne = comportement historique octet pour octet). Sur les longs mix : **Autoriser d’autres styles proches dans le mix**.
7. **Avancé** — valeurs réelles pour la graine affichée ; champs modifiés en vert, mémorisés par style.
8. **Directeur artistique** — décrire l’ambiance → **Proposer** ; option **Titre, description et tags FR + EN** ; **Plan titre par titre** (mix ≥ 1 h).
9. **Formats** — MP3 + MIDI toujours ; **WAV (sans perte)** optionnel.
10. **Découpage** (jobs > 30 min) — coupe milieu / transitions complètes / sans transitions ; bibliothèque et vidéos par morceau optionnelles.
11. **Pack** — préparer le ZIP complet en fin de rendu.
12. Option **Faire la musique et la vidéo en même temps sur le PC / Mac**.
13. **Générer le morceau**.

## 2. Bibliothèque

Écoute, téléchargements WAV / MP3 / MIDI / ZIP MIDI, détails (graine, moteur, nœud), renommage FR/EN, **Variation**, **Régénérer** (harmonie v1.12+), découpage, pack, YouTube, publication.

## 3. Panneau YouTube

Miniature / fond animé, mise en page, loudness, textes FR+EN, publication OAuth si chaînes configurées. Voir [YOUTUBE.md](YOUTUBE.md).

## 4. Admin

- **Nœuds de rendu (musique + vidéo)** — URL `http://hôte:8765`, jeton optionnel, découverte LAN, tout tester, historique.
- **Répartition** — forcer un nœud ; CT local = secours / parallèle ; **Musique sur le PC à partir de** N min.
- **PC IA (Ollama)** — URL + modèle + délai.
- **Chaînes YouTube** — multi-chaînes, défaut, liaisons par style (secrets jamais renvoyés).
- **Animations vidéo** — import des fonds.
- **Contexte du directeur artistique** — goût / veille (coupés par défaut).
- **Veille tendances**.
- **Marque / nom affiché**.

## 5. Mobile

Sous ~390 px la barre se replie ; le sélecteur de langue reste visible.

## Banque d'échantillons

Pianos, cordes, batterie acoustique, etc. depuis `assets/samples/` (voir [SAMPLES-LICENSES.md](../SAMPLES-LICENSES.md)). Le Rhodes échantillonné (jRhodes, CC BY-NC) n'est pas dans le dépôt public : synthèse à la place. Le piano Salamander ajoute automatiquement le crédit CC BY dans les descriptions YouTube.

## Veille tendances

Dans **Admin**, configurez les sources RSS publiques (liste par défaut fournie) et, si besoin, un **modèle Ollama dédié** à la veille. Lancement manuel ou planifié. Les propositions ont un bouton **Appliquer** (rien n’est appliqué seul). Les noms d’artistes sont retirés des textes générés.

## Profil & double authentification (v1.20.2)

Dans **Mon profil**, tu peux activer un TOTP optionnel : un **QR code** (SVG servi par `/api/me/totp/qr.svg`, sans service externe) + secret base32, puis confirmation par code. Les codes de récupération s’affichent **une seule fois** (téléchargement possible). Les passkeys restent optionnelles.

## Démo Styles (sans compte)

Sans connexion, chaque page de style propose un **aperçu de 15 secondes** (audio seul). Les fichiers démo ne rejoignent pas la bibliothèque et sont effacés automatiquement. Le bouton **Connectez-vous pour créer des morceaux complets** mène au login.

Depuis la v1.21.4, la liste « Bibliothèque » d’une page de style, sans connexion, ne montre **que les morceaux choisis par l’admin** (Admin › 06b, 10 au maximum, moins de 5 min) : lecture seule, sans téléchargement, sans YouTube ni actions de bibliothèque. Aucun choix → aucune piste affichée. Une fois connecté, chacun retrouve **ses** morceaux (l’admin voit toute la bibliothèque).

## Nouveautés v1.22.0 — ACE Music (IA)

- **Admin › 06d ACE Music (IA)** : activer ACE (désactivé par défaut), instrumental par défaut, durée par défaut (5 à 600 s),
  nœud préféré (automatique : PC NVIDIA puis Mac), délai maximal. Le tableau montre pour chaque nœud la version de l’agent,
  le GPU vu par ACE, la version d’ACE et si ACE est disponible (sinon la raison). **Tester les nœuds** refait le contrôle.
  Réglages enregistrés dans `/var/lib/soundtube/ace.json`. Option avancée : service ACE sur le CT lui-même (désactivée).
- **Créer** : quand ACE est activé et que tu es connecté comme admin, un choix **Moteur soundtube** / **ACE Music (IA)**
  apparaît. Avec ACE : description, instrumental (coché par défaut), paroles facultatives, durée, graine, titre facultatif,
  bouton « Reprendre la description du directeur artistique ». Le bouton Générer lance ACE sur le nœud choisi ; l’avancement
  s’affiche sous le formulaire. Le morceau arrive dans la bibliothèque, marqué ACE Music.
- Les autres comptes et les visiteurs ne voient pas ce choix et ne peuvent pas lancer ACE.
- Attribution : « ACE Music » renvoie vers https://acemusic.ai. Licence : voir [NODES.md](./NODES.md#9-ace-music-ia-sur-les-nœuds--v1220).
- Installation d’ACE sur le PC et le Mac, mise à jour des agents : [NODES.md](./NODES.md#9-ace-music-ia-sur-les-nœuds--v1220).

## Nouveautés v1.21.4

- **Admin › 06b Morceaux de la démo** : liste des morceaux terminés de moins de 5 minutes (filtre, « Sélection seulement »,
  écoute, « Tout décocher »). Coche jusqu’à **10** morceaux puis **Enregistrer** : ce sont les seuls que les visiteurs non
  connectés voient (et peuvent écouter) sur les pages Styles. La limite est vérifiée dans la page et par le serveur.
- **Admin › 06c Dossier de samples externes** : chemin du dossier (défaut `/mnt/samples`, typiquement le NAS monté en
  lecture seule, voir [MANUEL-INSTALLATION.md](./MANUEL-INSTALLATION.md#samples-du-nas-partage-smb-synology--hôte-proxmox--ct--v1214)),
  case « Utiliser ces samples », **Enregistrer**, **Re-scanner**, comptes par catégorie et fichiers ignorés.
- **Créer › Avancé › Kit de batterie › « Mes samples (dossier externe) »** : la batterie du morceau utilise tes one-shots
  (kick, caisse claire, clap, rim, charleys, ride, crash ; WAV / AIFF / FLAC). Un fichier par catégorie est choisi d’après la
  graine ; ce qui manque est complété par la batterie de synthèse. Le style, le groove et les autres instruments ne changent
  pas. Ces morceaux sont toujours rendus sur le CT. Détails : [MANUEL-INSTALLATION.md](./MANUEL-INSTALLATION.md#comment-le-moteur-utilise-ces-samples).
- **Bibliothèque par compte** : un compte créateur ou lecteur ne voit que ses propres morceaux ; l’admin voit tout.

## Nouveautés v1.21.3

- **Admin › 07 → Prompt système du directeur artistique** : colle ton propre prompt (jusqu’à 20 000 caractères, compteur),
  choisis la source (intégré / personnalisé / Modelfile), la température (défaut 0.7) et le contexte `num_ctx` (défaut 8192,
  16384 conseillé pour un long prompt). Bouton « Restaurer le prompt intégré ». Détails : [DIRECTEUR.md](./DIRECTEUR.md).
- Agent macOS : installateur corrigé (voir [NODES.md](./NODES.md)).

## Nouveautés v1.21.2

- **Morceaux** : une génération lancée avec « Découper en morceaux individuels » ouvre le panneau **Morceaux** du mix dès la fin du rendu et suit la découpe ; la bibliothèque se met aussi à jour seule (toutes les 15 s) quand des morceaux sont ajoutés ailleurs (autre onglet, ZIP, API).
- **ZIP complet** : textes en français **et** en anglais — `LISEZMOI.txt` + `README.txt`, `youtube-fr.txt` + `youtube-en.txt` (titre, description, tags du mix), et pour chaque morceau `<morceau>.txt` + `<morceau>.en.txt`. Avec « Vidéo par morceau », chaque morceau a sa vidéo MP4 dans `morceaux/`.
- **Admin › 07 Contexte du directeur** : le profil d'écoute s'affiche de nouveau et « Revenir au profil livré » fonctionne. Le profil actif est enregistré dans le dossier de données (`/var/lib/soundtube/gout.json`) et survit aux mises à jour ; sans profil personnel, un exemple générique est chargé.
- **Connexion avec double authentification** : l'étape « code » fonctionne de nouveau. Accès perdu : voir [EXPLOITATION.md](EXPLOITATION.md) (`scripts/admin-reset.js`).
