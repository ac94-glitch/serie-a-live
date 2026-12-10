# Calcio Live

[Apri Calcio Live](https://ac94-glitch.github.io/serie-a-live/)

Web app per seguire risultati, calendari e classifiche di sette competizioni di calcio. Puoi ricevere notifiche per gol e risultati finali, scegliendo le squadre e i campionati che segui.

## Installa su iPhone

Apri il sito in Safari, tocca Condividi e scegli «Aggiungi alla schermata Home». Apri l’app dalla Home e usa la campanella per configurare gli avvisi.

## Come funziona

GitHub Pages ospita la web app. Un Worker su Cloudflare gestisce le notifiche, usando i dati delle partite forniti da ESPN.

## Aggiornare da iPhone

1. Estrai lo ZIP nell’app File. In Safari apri il repository GitHub `ac94-glitch/serie-a-live` sul branch `main`.
2. Usa **Add file → Upload files**. Seleziona i file estratti e conferma con **Commit changes**. Il pacchetto segue la struttura del repository esistente. `index.html`, `worker.js`, `matches.js` e `wrangler.jsonc` si trovano tutti alla radice.
3. Controlla l’esito di **Actions → Pages** su GitHub e di **Deployments** nel Worker Cloudflare `serie-a-live-push`. Il collegamento esistente usa la radice del repository e il comando `npx wrangler deploy`. Per mantenere le iscrizioni usa lo stesso Worker, lo stesso binding `MATCH_MONITOR` e la migrazione `v1` inclusa.
4. Quando entrambe le pubblicazioni sono completate, chiudi e riapri la web app dalla schermata Home. Su iPhone le notifiche web richiedono iOS 16.4 o successivo e l’avvio dalla schermata Home.

## Scegliere le partite

Apri la campanella, scegli la competizione e abilita **Tutte le partite della competizione** oppure seleziona i singoli club. Puoi ripetere la scelta per ciascuna competizione. Ad esempio puoi seguire tutta la Serie A e solo le partite del Napoli in Champions League. La scelta di un club vale in casa e in trasferta nella competizione indicata.

Seleziona **Gol**, **Risultati finali** o entrambi. Queste due opzioni valgono per tutte le partite selezionate sul dispositivo. Con **Attiva avvisi** registri la prima scelta. In seguito usa **Salva preferenze**. Le vecchie iscrizioni generali partono con la Serie A, entrambi gli eventi e i titoli già salvati.

## Provare una notifica

Scegli Gol o Finale nell’anteprima, modifica l’intestazione e premi **Invia prova**. Torna alla Home. Dopo circa otto secondi il Worker prova a inviare il messaggio. Riapri la campanella per controllare l’esito. La conferma del dispositivo indica che il service worker ha mostrato la notifica. Un avviso partita apre il dettaglio della gara e della competizione corrispondenti.

## Controlli delle partite

Il server pianifica le gare per le preferenze attive e condivide la lettura del tabellone tra gli iscritti alla stessa competizione. Il calendario viene riletto al cambio delle preferenze e periodicamente. In prossimità del calcio d’inizio verifica lo stato. Durante la diretta aggiorna il risultato circa una volta al minuto. Un ritardo del feed ESPN può ritardare anche l’avviso.

## Verifica da terminale

Nella cartella estratta, con Node.js 22.12 o successivo, esegui `npm ci` e `npx wrangler deploy --dry-run` per verificare il pacchetto del Worker. Il deploy effettivo viene effettuato dalla build Cloudflare collegata al repository.
