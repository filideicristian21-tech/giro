/* Giro Mappe — configurazione.
 *
 * Tutto funziona già senza toccare nulla: mappa, ricerca, percorsi,
 * navigazione vocale, autovelox (OpenStreetMap) e segnalazioni.
 *
 * TRAFFICO IN TEMPO REALE (facoltativo, gratis fino a 2.500 richieste al giorno):
 *   1. Crea un account su https://developer.tomtom.com
 *   2. Copia la tua API key e incollala qui sotto tra le virgolette
 *      (oppure incollala nell'app: menu ☰ → Traffico in tempo reale).
 *
 * Guida completa: mappa/SETUP.md
 */
window.GIRO_MAPPE = {
  tomtomKey: "pXjqVwfN9ieQrUZgMpzfDEMNspTkHONu",
  // server di Giro: segnalazioni condivise tra tutti e prezzi carburanti del Ministero
  api: "https://giro-app-beta.vercel.app"
};
