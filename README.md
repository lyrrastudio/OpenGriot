# OpenGriot

**Ton assistant vocal personnel, en français, sur ton Mac. Gratuit, et tes données restent chez toi.**

Dis « Griot », pose ta question, il te répond à voix haute. Il comprend le français, reconnaît ta voix (et seulement la tienne), marche hors ligne, et demande ton « oui » avant toute action risquée.

> 🚧 **En construction.** Ce dépôt part du code d'[Open Ultron](https://github.com/codeWithNitish01/OpenUltron), en cours d'adaptation : français, macOS, installation en un clic et nouvelle interface. Le README d'origine est dans [`docs/OPENULTRON_README.md`](docs/OPENULTRON_README.md).

## Objectif

| | |
|---|---|
| Installation | Télécharger `OpenGriot.dmg`, glisser dans Applications, ouvrir. Aucun terminal, aucune clé API à copier. |
| Langue | Français d'abord : mot d'éveil « Griot », reconnaissance vocale et voix françaises. |
| Cerveau | Modèle local sur le Mac (hors ligne), et en option un modèle cloud gratuit connecté en un clic. |
| Vie privée | Micro, mot d'éveil, transcription et empreinte vocale restent sur le Mac. |
| Plateforme | macOS (puces Apple) pour commencer. |

## Feuille de route

- [ ] Jalon 1 : « Griot, quelle heure est-il ? » → réponse parlée en français, sans configuration, depuis une app Mac.
- [ ] Jalon 2 : orbe et interface OpenGriot, outils en français (météo, rappels, agenda, mails, lecture d'écran).

## Crédits

OpenGriot n'existerait pas sans :

- **[Open Ultron](https://github.com/codeWithNitish01/OpenUltron)** par Nitish : la couche assistant vocal (oreilles, voix ID, cerveau, outils, garde-fous).
- **[OpenJarvis](https://github.com/open-jarvis/OpenJarvis)** par Jon Saad-Falcon, Avanika Narayan et l'équipe Hazy Research / Scaling Intelligence Lab de Stanford : le framework en dessous ([article](https://arxiv.org/abs/2605.17172)).
- **[WeSpeaker](https://github.com/wenet-e2e/wespeaker)** : le modèle d'empreinte vocale (CC BY 4.0).

Détails dans [NOTICE](NOTICE). OpenGriot est un projet indépendant, sans lien avec ces auteurs ni avec Marvel / Disney.

## Licence

[Apache 2.0](LICENSE)
