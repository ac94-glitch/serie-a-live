# Notifiche Gol e Finale

Il sito resta su GitHub Pages. Il Worker Cloudflare usa un Durable Object SQLite per salvare le iscrizioni, raggruppare le partite in diretta nella stessa lettura ESPN e inviare le notifiche Web Push. È compatibile con il piano Workers Free. L’orario del primo controllo e quello dei controlli successivi sono salvati come allarme del Durable Object.

## Pubblicazione da iPhone

Estrai lo ZIP nell’app File. Nel repository GitHub `ac94-glitch/serie-a-live`, apri **Add file → Upload files** da Safari. Nella cartella pubblicata da GitHub Pages porta i file aggiornati `index.html`, `push.js` e `service-worker.js`. Lascia le icone e il manifest già presenti.

Per i file del server, crea prima la cartella `cloudflare` usando **Add file → Create new file** e indicando `cloudflare/wrangler.jsonc` come nome. Copia il contenuto del file omonimo dallo ZIP. Dopo il commit, apri la cartella `cloudflare` e carica gli altri file al suo interno, inclusi `package.json`, `package-lock.json`, `worker.js` e `matches.js`.

Dal [pannello Cloudflare](https://dash.cloudflare.com/), apri **Workers & Pages → Create application → GitHub**. Autorizza l’accesso al repository e imposta:

- Nome del Worker: `serie-a-live-push`
- Cartella radice: `cloudflare` se la cartella è alla radice del repository
- Comando di build: lascia vuoto
- Comando di deploy: `npx wrangler deploy`
- Branch di produzione: il branch GitHub dove hai caricato i file

Se Cloudflare chiede di configurare un sottodominio gratuito `workers.dev`, completa quel passaggio. Dopo **Save and Deploy**, copia l’URL del Worker e incollalo nella costante `PUSH_API` in `push.js`, usando il pulsante di modifica su GitHub. Con il commit di questo ultimo cambio, GitHub Pages pubblicherà la campanella. Il Worker genera e conserva la coppia di chiavi Web Push al primo accesso e restituisce alla web app solo la chiave pubblica.

## Pubblicazione tramite terminale

Dalla cartella `serie-a-live/cloudflare`, con Node.js 22 o successivo:

```sh
npm ci
npx wrangler login
npm run deploy
```

Copia l’URL del Worker in `PUSH_API` e pubblica `index.html`, `push.js` e `service-worker.js` su GitHub Pages. Se usi un dominio diverso, aggiorna anche `APP_URL` in `wrangler.jsonc`.

## Prova su iPhone

Apri Serie A Live dalla schermata Home, entra nei dettagli di una partita futura o in corso e tocca la campanella. Dopo aver consentito gli avvisi, controlla il messaggio «Avvisi Gol e Finale attivi». Chiudi l’app e verifica la consegna durante la partita. Toccando un avviso si riaprono i dettagli della partita. Un secondo tocco sulla campanella disattiva gli avvisi per quella partita.

Il controllo al minuto parte quando la fonte dati conferma la diretta. Al calcio d’inizio sono previsti controlli più distanziati se il feed risulta ancora in attesa. I rinvii con nuovo orario vengono riprogrammati quando il feed lo comunica. A FT il monitoraggio della partita termina e lo stesso allarme rimane disponibile per le eventuali partite ancora seguite.
