# Giro Mappe: configurazione

Giro Mappe funziona già così com'è, senza chiavi e senza pagare nulla:

- mappa (OpenFreeMap / OpenStreetMap), vista scura e satellite
- ricerca di indirizzi e luoghi
- percorsi in auto, bici e a piedi, con alternative
- navigazione passo passo con voce in italiano, ricalcolo automatico se sbagli strada
- avvisi per gli autovelox fissi (dati OpenStreetMap)
- segnalazioni stile Waze: polizia, incidenti, traffico, pericoli, lavori…
- Casa, Lavoro, luoghi salvati e cronologia

**Apri sul telefono:** https://filideicristian21-tech.github.io/giro/mappa/

Per usarla come un'app: in Safari tocca **Condividi → Aggiungi alla schermata Home**
(su Android, in Chrome: **⋮ → Installa app**). Concedi la posizione quando te la chiede.

Ci sono due aggiunte facoltative e gratuite.

---

## 1. Traffico in tempo reale (TomTom, gratis)

Senza chiave, i tempi di viaggio sono **stimati** in base al giorno e all'ora.
Con una chiave TomTom ottieni:

- le strade colorate verde / arancione / rosso sulla mappa, più incidenti e cantieri
- percorsi e orari di arrivo che tengono conto delle code vere
- i tratti in coda colorati sul percorso
- durante la guida, ogni 4 minuti l'app cerca un percorso più veloce e te lo propone a voce

Come fare:

1. Vai su https://developer.tomtom.com e crea un account gratuito.
2. Nella dashboard apri **Keys** e copia la chiave (la "API key" del progetto predefinito va bene).
3. Hai due possibilità:
   - **dall'app**: menu ☰ → *Chiave API TomTom* → incolla → **Salva chiave**. Vale solo su quel telefono.
   - **per tutti**: incollala in `mappa/config.js` al posto di `""` in `tomtomKey: ""`.
     Attenzione: in questo caso la chiave è visibile a chiunque apra il sito. Su developer.tomtom.com
     puoi limitarla al dominio `filideicristian21-tech.github.io`.

Il piano gratuito comprende migliaia di richieste al giorno per le tessere del traffico e circa
2.500 calcoli di percorso al giorno: per un uso personale bastano.

## 2. Segnalazioni condivise con tutti (Firebase, gratis)

Senza questa configurazione le segnalazioni restano **solo sul tuo telefono**.
Per farle vedere a tutti gli utenti (come Waze) si usa lo stesso progetto Firebase dell'app Giro.

1. Prima segui i passi 1 e 2 di [`../SETUP.md`](../SETUP.md) per creare il progetto Firebase e
   compilare `firebase-config.js` (nella cartella principale del repository).
2. Nella console Firebase: **Build → Firestore Database → Crea database**.
   Scegli una località europea (ad esempio `eur3` o `europe-west`) e avvia in **modalità produzione**.
3. Apri la scheda **Regole**, sostituisci tutto con queste regole e premi **Pubblica**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /giro_segnalazioni/{id} {
      allow read: if true;
      // nuova segnalazione: solo i campi previsti, durata massima 7 giorni
      allow create: if request.resource.data.keys().hasOnly(['type','lon','lat','t','exp','by','up','gone'])
        && request.resource.data.type in ['traffico','polizia','incidente','pericolo','lavori','autovelox','chiusa','meteo','ostacolo']
        && request.resource.data.lat is number && request.resource.data.lon is number
        && request.resource.data.exp is number
        && request.resource.data.exp < request.time.toMillis() + 7 * 24 * 3600 * 1000
        && request.resource.data.up == 0 && request.resource.data.gone == 0;
      // conferme "Ancora lì" / "Non c'è più": si possono cambiare solo i contatori e la scadenza
      allow update: if request.resource.data.diff(resource.data).affectedKeys().hasOnly(['up','gone','exp'])
        && request.resource.data.exp < request.time.toMillis() + 7 * 24 * 3600 * 1000;
      allow delete: if false;
    }
  }
}
```

4. Ricarica Giro Mappe: nel menu ☰ la sezione *Segnalazioni* mostra
   «✅ Condivise con tutti gli utenti».

Il piano gratuito Spark di Firebase basta: le segnalazioni scadono da sole
(il traffico dopo 1 ora, la polizia dopo 1 ora e mezza, i lavori dopo 3 giorni…).

---

## Come si usa

- **Cercare**: scrivi nella barra in alto. Puoi anche scrivere coordinate, ad esempio `45.4642, 9.19`.
- **Puntina**: tieni premuto sulla mappa (su computer: tasto destro).
- **Indicazioni**: tocca un luogo → *Indicazioni* → scegli Auto, Bici o A piedi e il percorso → **Avvia**.
  Tocca «La tua posizione» per partire da un altro punto.
- **Simula**: fa "guidare" l'app da sola lungo il percorso, utile per provarla da fermo
  (durante la simulazione il pulsante ×1 / ×2 / ×4 / ×8 cambia la velocità).
- **Segnalare**: pulsante giallo ⚠ in basso a destra. Tocca una segnalazione sulla mappa per
  confermarla («Ancora lì») o toglierla («Non c'è più»).
- **Livelli**: pulsante in alto a destra per mappa standard, scura, satellite, traffico,
  segnalazioni e autovelox.
- **Durante la guida**: se sposti la mappa compare **Ricentra**; il pulsante altoparlante
  attiva o spegne la voce; lo schermo resta acceso.

## Servizi usati

| Cosa | Servizio | Chiave |
|---|---|---|
| Mappa | OpenFreeMap (dati © OpenStreetMap) | no |
| Satellite | Esri World Imagery | no |
| Ricerca | Photon (komoot), riserva Nominatim | no |
| Percorsi | OSRM su routing.openstreetmap.de, riserva router.project-osrm.org | no |
| Autovelox fissi | OpenStreetMap tramite Overpass API | no |
| Traffico in tempo reale | TomTom | sì, gratis |
| Segnalazioni condivise | Firebase Firestore | sì, gratis |

I servizi gratuiti di OpenStreetMap sono pensati per un uso moderato: per un'app con
molti utenti conviene passare a un servizio a pagamento o ospitarli in proprio.
