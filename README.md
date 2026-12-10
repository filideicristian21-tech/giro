# Giro

## Giro Mappe — mappe e navigatore

Mappa con ricerca, percorsi in auto, bici e a piedi, navigazione con voce in italiano, traffico e segnalazioni stile Waze (polizia, incidenti, autovelox…).

Funzioni intelligenti:
- **Quando partire**: traffico previsto nelle prossime 3 ore e orario migliore per partire
- **Tappe lungo il percorso**: benzina, ricarica, bar, ristoranti… con i minuti di deviazione, anche durante la guida
- **Vicino a te** e **parcheggi all'arrivo**
- **Meteo all'arrivo** con consigli (ombrello, nebbia, ghiaccio, neve)
- **Meteo sul percorso**: pioggia, nebbia, neve, ghiaccio, temporali e vento previsti nel punto e all'ora in cui ci passi, con barra colorata, icone sulla mappa e avviso a voce poco prima
- **Dov'è la mia auto**: sticker dell'auto sulla mappa; il parcheggio si salva da solo quando arrivi, quando chiudi la guida o quando l'app capisce che hai smesso di guidare (anche senza navigatore)
- **Pericoli automatici** (TomTom): strade chiuse, incidenti, lavori, veicoli fermi, nebbia, ghiaccio, allagamenti; con strada chiusa sul percorso ricalcola da solo
- **Autovelox** sempre sulla mappa, con avviso «Rallenta» se superi il limite
- **Limite di velocità** della strada in cui sei (cartello in guida, da OpenStreetMap) con avviso se lo superi
- **Temperatura in tempo reale** sulla mappa, con le prossime ore
- **Colori del traffico**: giallo = un po' di traffico, rosso = tanto traffico, rosso scuro = strada chiusa
- **Segnalazioni condivise**: polizia, incidenti, autovelox mobili… visibili a tutti (server Giro su Vercel)
- **Benzina più economica**: prezzi ufficiali del Ministero vicino a te e lungo il percorso (benzina, diesel, GPL, metano)
- **Costo del viaggio**: carburante in base al consumo della tua auto + pedaggio stimato
- **Avvisi ZTL** (OpenStreetMap): sul percorso e in guida, con orari quando disponibili
- **Corsie agli svincoli** (TomTom) e **mappa scura automatica** di notte e nelle gallerie
- **Mezzi pubblici**: bus, metro, tram e treni con orari (Transitous, uso non commerciale)
- **Monopattini e bici in sharing** liberi vicino a te, con il pulsante per aprire l'app dell'operatore
- **Viaggio lungo**: soste consigliate ogni 2 ore e meteo lungo la strada
- **Statistiche e punteggio di guida**: km, tempo in coda, spesa, frenate brusche, velocità
- **Parcheggi con tariffe e posti** (OpenStreetMap) e **promemoria della sosta** con avviso e calendario
- **SOS incidente**: rileva un urto forte, chiede se stai bene e prepara 112 e messaggio al tuo contatto
- **Assistente vocale**: «quanto manca?», «c'è traffico verso casa?», «segnala polizia»… anche a mani libere con «Ehi Giro»
- **Punti e classifica** per chi segnala
- **Spotify** in guida (brano e comandi)
- **Edifici in 3D**
- **Tempi in tempo reale** per Casa e Lavoro nella schermata iniziale
- **Evita pedaggi, autostrade e traghetti**
- **Condividi l'orario di arrivo** durante la guida
- **Comandi vocali** (🎤): «portami a casa», «benzinaio», «dov'è la mia auto», «portami in piazza Navona»

**Apri sul telefono:** https://filideicristian21-tech.github.io/giro/mappa/

Funziona subito, senza chiavi. Per il traffico in tempo reale e le segnalazioni condivise con tutti segui `mappa/SETUP.md` (tutto gratis).

## Giro — Trasferimenti

App dimostrativa: invia, chiedi e dividi le spese con gli amici, e scrivi in chat. Il saldo e i trasferimenti sono simulati: nessun pagamento reale viene effettuato.

**Apri sul telefono:** https://filideicristian21-tech.github.io/giro/

Per ora si entra con **Entra con nome**. I pulsanti Google e X restano in configurazione finché non si compilano i valori in `firebase-config.js` (guida in `SETUP.md`).
