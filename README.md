# Calcio Live

[Apri Calcio Live](https://ac94-glitch.github.io/serie-a-live/)

Web app per seguire risultati, calendari e classifiche di sette competizioni di calcio. Puoi ricevere notifiche per gol e risultati finali, scegliendo le squadre e i campionati che segui.

## Installa su iPhone

Apri il sito in Safari, tocca Condividi e scegli «Aggiungi alla schermata Home». Apri l’app dalla Home e usa la campanella per configurare gli avvisi.

## Come funziona

GitHub Pages ospita la web app. Un Worker su Cloudflare gestisce le notifiche, usando i dati delle partite forniti da ESPN.

## Aggiornamenti e uso senza rete

Dopo un primo caricamento online, il browser può conservare la struttura della web app e l'ultima giornata corrente visualizzata in Partite per ciascuna competizione. Se la stagione non si carica, la copia salvata mostra data e ora. Le schede salvate sono di sola lettura. Dirette, dettagli, loghi esterni, classifiche e notifiche richiedono la rete. Il browser può liberare lo spazio o impedire la memorizzazione.

Il service worker controlla gli aggiornamenti all'apertura e quando torni nell'app dopo almeno un'ora. Le nuove risorse entrano in uso alla successiva apertura o ricarica. Se la connessione ritorna mentre l'app è aperta, l'app prova ad aggiornare i dati.

## Pubblicazione

Apri le modifiche in un ramo di lavoro e verifica la pull request prima di unirla a `main`. GitHub Pages pubblica dalla radice. Controlla Actions su GitHub e Deployments nel Worker Cloudflare `serie-a-live-push`. Il comando è `npx wrangler deploy`. Mantieni il binding `MATCH_MONITOR` e la migrazione `v1` per conservare le iscrizioni.

- `index.html` contiene la struttura e il tema iniziale. `style.css` contiene gli stili e `app.js` la logica della web app.
- A ogni rilascio del frontend aggiorna insieme la versione HTML, i parametri delle risorse modificate e la versione della cache in `service-worker.js`. Pubblica i file insieme.
- `push.js` e `service-worker.js` gestiscono gli avvisi sul dispositivo. `worker.js` e `matches.js` gestiscono il servizio Cloudflare.
- La cache dei calendari passati viene riutilizzata per 24 ore solo per date lontane dalla giornata corrente e con tutte le partite concluse. Le richieste push restano escluse.

## Dettagli partita

**Info** confronta i risultati più recenti disponibili su ESPN e mostra i precedenti in ordine cronologico inverso. Tocca la forma di una squadra per vedere gli avversari e i risultati dal suo punto di vista. V indica vittoria, N pareggio e P sconfitta.

Per una partita futura viene mostrata la posizione attuale fornita da ESPN. A gara iniziata la posizione precedente è una stima ricostruita dai risultati del torneo prima della partita, ordinata per punti, differenza reti e gol fatti. Non tiene conto di penalizzazioni o altri criteri di spareggio. Nelle coppe è limitata alla fase campionato.

**Statistiche** include gli xG solo se ESPN fornisce entrambi i valori. **Formazioni** mostra una squadra per volta. Le posizioni sul campo sono indicative e dipendono da modulo e ruoli. In assenza di dati sufficienti resta disponibile la lista dei giocatori comunicati.

## Scegliere le partite

In **Competizioni**, tocca l’ingranaggio accanto al torneo. Attiva **Tutte le partite** oppure disattiva questa opzione e usa le campanelle dei singoli club. Puoi seguire tutta la Serie A e solo il Napoli in Champions League. Le selezioni individuali restano memorizzate quando attivi il torneo intero.

La campanella in alto mostra il riepilogo delle competizioni, delle squadre e delle singole partite seguite. Da qui puoi gestire l’attivazione generale, gli eventi e la notifica di prova.

In **Avvisami per** scegli calcio d’inizio, gol, rettifiche del punteggio, espulsioni, intervallo e risultato finale. Puoi impostare un promemoria 15 minuti prima delle partite con orario confermato. Le scelte valgono per tutte le partite seguite sul dispositivo. Con **Notifiche attive** le modifiche vengono salvate automaticamente. Se il salvataggio fallisce, premi **Riprova il salvataggio**.

In **Dettagli partita**, usa la campanella in alto a sinistra per attivare o silenziare una singola gara prima del calcio d’inizio o durante la diretta. Puoi seguirla anche senza selezionare la squadra o la competizione. Il pallino verde sulla scheda conferma gli avvisi attivi. Questa scelta è immediata e vale solo per quella partita sul dispositivo corrente. Gli avvisi già consegnati al servizio push possono comunque arrivare.

Il promemoria usa l’ora italiana. La rettifica viene segnalata se ESPN riduce il punteggio già rilevato. Non è possibile identificare con certezza la causa o segnalare eventi rimossi tra due controlli. Espulsioni e intervallo dipendono dalla disponibilità dei relativi dati.

## Provare una notifica

Apri **Notifica di prova**, scegli Gol o Finale e premi **Invia prova**. Torna alla Home. Dopo circa otto secondi il Worker prova a inviare il messaggio. Riapri la campanella per controllare l’esito. La conferma del dispositivo indica che il service worker ha mostrato la notifica. Un avviso partita apre il dettaglio della gara e della competizione corrispondenti.

## Controlli delle partite

Il server pianifica le gare per le preferenze attive e condivide la lettura del tabellone tra gli iscritti alla stessa competizione. Il calendario viene riletto al cambio delle preferenze e periodicamente. In prossimità del calcio d’inizio verifica lo stato. Durante la diretta aggiorna il risultato circa una volta al minuto. Un ritardo del feed ESPN può ritardare anche l’avviso.

## Verifica da terminale

Nella radice del progetto, con Node.js 22.12 o successivo, esegui `npm ci` e `npx wrangler deploy --dry-run` per verificare il pacchetto del Worker. Il deploy effettivo viene effettuato dalla build Cloudflare collegata al repository.


Per il test della web app usa Node.js e Chromium. Installa Playwright localmente con `npm install --no-save --package-lock=false playwright`, esegui `npx playwright install chromium` e poi `node tests/web.cjs`. Puoi anche impostare `CHROMIUM` al percorso del browser già installato. Il test usa dati simulati e un server locale. Non invia notifiche reali.

Esegui `node --test tests/notifications.mjs` per controllare eventi, preferenze e promemoria senza inviare notifiche.
