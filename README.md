# Normattiva MCP Server

Server MCP (Model Context Protocol) per consultare la **banca dati normativa italiana** tramite le API Open Data di [Normattiva](https://dati.normattiva.it).

Questo server permette a **Claude** (via Claude Desktop, Cowork, o Claude Code) di interrogare direttamente Normattiva per recuperare testi normativi ufficiali dello Stato italiano, riducendo drasticamente il rischio di allucinazioni sulla normativa.

## Cosa può fare

- **Dettaglio atto**: recupera il testo di un atto (un singolo articolo, anche `-bis`/`-ter`/… e decimale come il 452-bis.1, o l'intero testo), identificandolo per **nome comune** (es. `nome_codice="codice civile"`), per tipo+numero+anno (es. "R.D. 639/1910") oppure per codice redazionale. Un articolo più lungo del tetto di dimensione arriva **diviso in parti**, che lette di seguito come dice la risposta danno tutto il testo, senza perdere né ripetere nulla
- **Testo vigente a una data** (`data_vigenza`): la versione storica di un articolo dalla multivigenza di Normattiva, con le date della versione restituita e un avviso esplicito quando il testo storico non è disponibile
- **Corpi normativi**: elenco cablato e verificato di **~55 codici, testi unici e leggi fondamentali** (Costituzione, c.c., c.p., c.p.c., c.p.p., c.p.a., TUB, TUF, TUIR, TUEL, TU edilizia, ecc.) richiamabili per nome, con l'allegato giusto già selezionato
- **Ricerca semplice**: cerca atti normativi per parole chiave
- **Ricerca avanzata**: filtra per tipo di atto, date, vigenza, numero
- **Trova atto specifico**: trova una norma precisa (es. "D.Lgs. 152/2006")
- **Atti aggiornati**: monitora le modifiche normative recenti
- **Tipologie e collezioni**: elenca i tipi di atto e le raccolte predefinite

## Requisiti

- **Node.js 20+** (consigliato 22 LTS; l'immagine Docker usa la 22)
- **npm** (incluso con Node.js)
- **Claude Desktop** con supporto MCP (o Claude Code / Cowork)

## Installazione

### 1. Installa Node.js (se non ce l'hai già)

Su macOS con Homebrew:
```bash
brew install node
```

Oppure scaricalo da [nodejs.org](https://nodejs.org).

### 2. Scarica e compila il server

```bash
# Entra nella cartella del progetto
cd normattiva-mcp

# Installa le dipendenze
npm install

# Compila il progetto
npm run build
```

### 3. Configura Claude Desktop

Apri il file di configurazione di Claude Desktop:

- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

Aggiungi il server alla sezione `mcpServers`:

```json
{
  "mcpServers": {
    "normattiva": {
      "command": "node",
      "args": ["/PERCORSO/COMPLETO/normattiva-mcp/build/index.js"]
    }
  }
}
```

**IMPORTANTE**: Sostituisci `/PERCORSO/COMPLETO/` con il percorso reale dove hai salvato la cartella. Ad esempio:
```json
"args": ["/Users/tuonome/normattiva-mcp/build/index.js"]
```

### 4. Riavvia Claude Desktop

Chiudi e riapri l'app Claude Desktop. Il server Normattiva dovrebbe apparire tra i tool disponibili.

## Utilizzo

Una volta configurato, puoi chiedere a Claude cose come:

- *"Cerca su Normattiva le norme sulla gestione dei rifiuti"*
- *"Trovami il D.Lgs. 152/2006 su Normattiva"*
- *"Quali decreti legislativi sono stati emanati nel 2024 in materia di ambiente?"*
- *"Mostrami gli atti normativi aggiornati nell'ultimo mese"*
- *"Cerca su Normattiva l'art. 7 del D.Lgs. 267/2000"*

Claude utilizzerà automaticamente gli strumenti del server MCP per interrogare la banca dati ufficiale.

## Strumenti disponibili

| Strumento | Descrizione |
|-----------|-------------|
| `dettaglio_atto` | Testo di un atto o di un articolo (anche `-bis`/`-ter` e decimali come il 452-bis.1; gli articoli lunghi in parti); identificabile per `nome_codice`, tipo+numero+anno o codice redazionale |
| `corpi_normativi` | Elenco dei codici/testi unici/leggi fondamentali richiamabili con `nome_codice` |
| `ricerca_semplice` | Ricerca per parole chiave nel titolo e testo |
| `ricerca_avanzata` | Ricerca con filtri (tipo atto, date, vigenza, ecc.) |
| `trova_atto_specifico` | Trova un atto per tipo + numero + anno |
| `atti_aggiornati` | Atti modificati in un periodo |
| `tipi_atto` | Elenco tipologie di atti |
| `collezioni_predefinite` | Raccolte preconfezionate |

### Esempi di richieste dirette

```
dettaglio_atto(nome_codice="codice civile", articolo=2043)      → art. 2043 c.c.
dettaglio_atto(nome_codice="c.p.", articolo=609, estensione="bis") → art. 609-bis c.p.
dettaglio_atto(nome_codice="cpa", articolo=29)                  → art. 29 c.p.a.
dettaglio_atto(nome_codice="c.p.", articolo=270, estensione="quinquies", decimale=1) → art. 270-quinquies.1 c.p.
dettaglio_atto(nome_codice="c.p.", articolo=601, decimale=1)    → art. 601.1 c.p.
dettaglio_atto(nome_codice="231/2001", articolo=25, estensione="octies.1") → art. 25-octies.1 D.Lgs. 231/2001
dettaglio_atto(tipo_atto="DECRETO LEGISLATIVO", numero=47, anno=2026, articolo=9, parte=2)
                                                                 → seguito (le note) di un articolo lungo
dettaglio_atto(tipo_atto="DECRETO LEGISLATIVO", numero=152, anno=2006, articolo=192)
dettaglio_atto(nome_codice="testo unico successioni", articolo=48, data_vigenza="2024-01-02")
                                                                 → art. 48 TUS vigente al 02/01/2024
```

## Codici tipo atto più comuni

| Codice | Tipo |
|--------|------|
| PLE | LEGGE |
| PLL | DECRETO LEGISLATIVO |
| PDL | DECRETO-LEGGE |
| DCT | DECRETO |
| PPR | DECRETO DEL PRESIDENTE DELLA REPUBBLICA |
| PCM_DPC | DECRETO DEL PRESIDENTE DEL CONSIGLIO DEI MINISTRI |
| PLC | LEGGE COSTITUZIONALE |
| COS | COSTITUZIONE |

## Note tecniche

- Le API di Normattiva sono gratuite e pubbliche
- L'endpoint di produzione è `https://api.normattiva.it`
- Il server usa il trasporto `stdio` (standard per MCP con Claude Desktop)
- Con `--http` (`node build/index.js --http`) il server parla **Streamable HTTP senza sessioni**,
  in un solo processo: è il modo usato sul server dello studio, dietro l'ingresso del plugin
  iCodici Legal (strumenti `normattiva_…`). Endpoint `/mcp/<MCP_URL_TOKEN>` (chiave di almeno 32
  caratteri; chiave sbagliata o assente → 404, mai 401), salute `/healthz`, porta `PORT`
  (predefinita 8000). Senza `MCP_URL_TOKEN` l'endpoint è `/mcp` e resta aperto: solo per le prove.
  Un header `MCP-Protocol-Version` che l'SDK non conosce (es. `2026-07-28` dei client Claude
  recenti) viene riportato all'ultima versione supportata. Per gli avvisi GHSA-f897-62hf-6gxq e
  GHSA-46jr-4wx8-v453 dell'SDK (1.32.2) il corpo di una richiesta ha un tetto di 256 KiB (oltre:
  413) e gli argomenti di una chiamata al massimo 100 elementi (`maxToolInputElements`): l'SDK
  da solo non li applica, perché il corpo lo legge il server e l'opzione è spenta per default.
  Test: `npm run test-http`, senza rete.
  Fino alla 1.4.1 il server in rete passava da supergateway, una sessione e un processo `node`
  per client: vedi la storia del Dockerfile.
- I log vengono scritti su `stderr` (non interferiscono con il protocollo MCP) e non contengono le
  parole cercate dall'utente (`testoRicerca` e `titoloRicerca` diventano `[omesso]`): possono
  contenere nomi o fatti di una pratica
- La versione del server si scrive solo in `package.json`: il server la legge da lì
  (initialize, `/healthz`, log di avvio)
- Il Dockerfile costruisce in due stadi su Node 22 e l'immagine finale gira come utente `node`,
  non root: il server non scrive su disco
- `dettaglio_atto` gestisce anche i **testi unici e i codici approvati con decreto** (codice civile, penale, procedura civile/penale, c.p.a., TULPS, legge fallimentare, ecc.): i loro articoli stanno negli **allegati** dell'atto (`flagTipoArticolo` dell'API: 0 = corpo, N = allegato N-esimo) e vengono cercati automaticamente in corpo e allegati 1–3. Il **codice civile** è l'allegato 2 del R.D. 262/1942 (l'allegato 1 sono le preleggi); il **c.p.a.** è l'allegato 2 del D.Lgs. 104/2010.
- Gli articoli con estensione (`-bis`, `-ter`, … fino a `-vicies`) si recuperano con `articolo=N` + `estensione` (campo `sottoArticolo` dell'API: 2 = bis, 3 = ter, …).
- Gli **articoli decimali** (270-quinquies.1, 452-bis.1, 601.1 c.p.; 25-octies.1 D.Lgs. 231/2001, …) si recuperano con `decimale=N`, oppure con il decimale in coda all'estensione (`estensione="quinquies.1"`). L'API li individua col campo `sottoArticolo1`, non documentato: 10 = articolo base, 20 = `.1`, 30 = `.2`, … (la numerazione dei link `caricaArticolo` del sito; i valori 1, 2, … danno 404); un decimale senza estensione va con `sottoArticolo` 1. Verificato sull'API l'8/11/2026 e l'11/12/2026.
- Un **articolo più lungo del tetto di dimensione** (es. art. 9 D.Lgs. 47/2026: ~37.000 caratteri di testo e ~15.500 di «Note all'art.») arriva **diviso in parti**: la risposta dice «parte 1 di N» e come chiedere il seguito (`parte=2`, `3`, …). Il taglio cade preferibilmente all'inizio delle «Note all'art.» della Gazzetta, poi a fine riga (fine di un comma o di una lettera); ogni parte ripete intestazione, riga di vigenza e avvisi. Le parti sono le stesse da qualunque via si chieda l'articolo: la vista di default dà la parte 1 dell'art. 1 e rimanda ad `articolo=1` (più `allegato=1` per un testo unico) per il seguito. Per questo il tetto delle parti conta solo l'intestazione dell'atto e la riga di vigenza; ciò che cambia con la via (corpo normativo, rinvii in coda, istruzioni per il seguito) o da una chiamata all'altra (il motivo di un avviso sulla vigenza) sta in riserve fisse. `note=false` esclude quelle note (blocco `note-akn` dell'HTML), anche con `testo_completo`.

### Vigenza: il testo a una data passata

Fino alla 1.5.0 `dettaglio_atto` inviava `data_vigenza` a Normattiva e la
stampava nell'intestazione ("vigenza: 2024-01-02"), ma il testo era sempre
quello vigente oggi. Verificato sull'API il 16/11/2026:

- **`/atto/dettaglio-atto` restituisce sempre il testo vigente oggi.** Ignora
  `dataVigenza` in ogni formato (AAAA-MM-GG; AAAA-GG-MM, come indica la
  documentazione; anche valori senza senso) e ignora `versione`, `idGruppo` e
  `progressivo`. Il server quindi non la invia più.
- **Ogni risposta dichiara però la versione restituita**, nei campi
  `articoloDataInizioVigenza` e `articoloDataFineVigenza` (AAAAMMGG; `0` = non
  indicata, `99999999` = senza termine). Es. TUS art. 48 oggi: dal 01/01/2025 al
  31/12/2026.
- **Il testo storico viene da `/atto/dettaglio-atto-urn`** (rev. 10 della
  documentazione Open Data, 10/03/2026) con una URN NIR e il suffisso
  `!vig=AAAA-MM-GG`. Senza `!vig` quell'endpoint restituisce l'ultima versione
  anche se futura (TUS art. 48: «ARTICOLO ABROGATO», in vigore dal 01/01/2027),
  quindi il server lo usa solo con la data.
- **La URN va scritta come la vuole il parser dell'API**: emettitore `stato` e tipo
  d'atto come denominazione con i punti, es.
  `urn:nir:stato:decreto.del.presidente.della.repubblica:1986-04-26;131~art48!vig=2024-01-02`.
  La forma canonica `urn:nir:presidente.repubblica:decreto:…` è rifiutata (HTTP
  400, codice 1003), come la forma `AAAA;numero` indicata dalla documentazione.
  Allegato `:N` (lo stesso N di `flagTipoArticolo`), estensione attaccata al
  numero (`~art163bis`), decimale in coda (`~art270quinquies.1`, verificato
  l'11/12/2026), Costituzione `urn:nir:stato:costituzione:1947-12-27` senza
  numero. I regi decreti-legge danno «atto non trovato» in tutte le forme
  provate: per loro c'è solo l'avviso. Un decimale senza estensione no: con
  `~art601.1` Normattiva restituisce sempre l'art. 601, anche alle date in cui
  il 601.1 è in vigore (verificato al 01/08/2026; il 601.1 c'è dal 16/07/2026).
  Per questi articoli il server non chiede la versione storica: il testo di oggi
  esce con l'avviso e il motivo, senza link.

Come si comporta `dettaglio_atto` con `data_vigenza`:

- l'articolo si prende come sempre; se la versione dichiarata comprende la data
  è già il testo giusto (nessuna richiesta in più), altrimenti si chiede per URN
  quella vigente alla data. Sotto l'intestazione c'è sempre una riga che dice
  quale versione è stata restituita, es. *"Testo vigente al 02/01/2024: versione
  in vigore dal 01/01/1991 al 02/10/2024, dalla multivigenza di Normattiva"*, con
  il link per verificarla su normattiva.it (il resolver del sito accetta la stessa
  URN);
- se alla data l'articolo non c'era ancora, Normattiva risponde «NON ANCORA
  ESISTENTE O VIGENTE» e il server lo dice, senza il testo di oggi;
- se la versione storica non arriva (URN non componibile o non riconosciuta,
  errore persistente, tempo esaurito, blocco anti-bot, oppure per URN arriva un
  altro articolo: numero, estensione e decimale si confrontano con quelli
  chiesti, e in quel caso il link della URN non si propone), il
  testo di oggi esce con l'avviso
  **"TESTO NON VIGENTE ALLA DATA RICHIESTA"** in testa e in fondo, le date della
  versione restituita, il motivo e il link per verificare. Se Normattiva non
  dichiara nemmeno le date, l'avviso è **"VIGENZA NON VERIFICATA"**;
- se oggi l'articolo non ha testo, con `data_vigenza` la versione alla data si
  chiede comunque; se non arriva, la risposta dice che la data non è stata
  applicata;
- controllo euristico: un testo vigente a una data non può citare atti datati
  dopo di essa (le versioni storiche provate non ne citano, il testo di oggi del
  TUS art. 48 cita due volte il D.Lgs. 18 settembre 2024, n. 139). Gli atti
  successivi trovati nel testo vengono elencati nell'avviso;
- `testo_completo` fa lo stesso articolo per articolo, con un riepilogo in testa
  degli articoli senza versione storica (distinguendo "non vigente" da "non
  verificata") o non ancora in vigore. Al primo blocco anti-bot, nella scansione
  o su una URN, non chiede altre versioni: gli articoli restanti escono con
  l'avviso e l'invito ad attendere;
- senza `data_vigenza` la riga dice *"Testo vigente oggi: versione in vigore
  dal …"* e, se la versione ha una data di fine, da quando il testo cambia.

In `ricerca_avanzata` e `trova_atto_specifico` il parametro `vigenza` dell'API è
solo un filtro sugli atti (esclude quelli entrati in vigore dopo la data, non
quelli abrogati prima) e non restituisce testi: le descrizioni ora lo dicono, e il
rinvio a `dettaglio_atto` nei risultati porta con sé la data.

Test: `npm run test-guasti` simula una risposta che ignora la data (avviso), la
versione storica per URN, la data già compresa nella versione di oggi,
l'articolo non ancora in vigore, la URN con due atti, `testo_completo`, i
decimali (col decimale nella URN, senza URN per il 601.1) e gli articoli lunghi
letti parte per parte seguendo le istruzioni della risposta;
`npm run smoke` prova contro l'API reale TUS art. 48 e D.P.R. 131/1986 art. 48 al
2024-01-02, c.p.c. art. 163-bis al 2022-01-01 e 183-bis al 2000-01-01, e per i
decimali D.Lgs. 231/2001 art. 25-octies.1 al 2022-06-01 e c.p. art. 270-quinquies.1
al 2010 (non ancora in vigore). Questi casi passano con l'avviso solo se il
testo storico è mancato per un guasto passeggero (errore temporaneo, blocco
anti-bot, tempo esaurito): con un altro motivo, come «un altro articolo» per
URN, l'API è cambiata e lo smoke fallisce. `npm run smoke -- decimale parti`
lancia solo i casi il cui nome contiene una delle parole, per provare con poche
chiamate;
`npm run valida-corpi` controlla ogni settimana che la URN di ogni voce della
tabella sia riconosciuta.

### Limiti di dimensione e di tempo

Un risultato troppo grande, o una chiamata troppo lunga, vengono scartati dal
client (o dal connettore) **per intero**: l'utente vede un errore generico invece
del contenuto. Il server previene entrambi i casi:

- **Tetto di dimensione (40.000 caratteri).** Oltre la soglia la risposta viene
  troncata sul confine dell'ultimo articolo completo, con una nota esplicita su
  come restringere la richiesta. Un singolo articolo più lungo non si tronca:
  arriva diviso in parti (`parte`). Il tetto si regola con la variabile
  d'ambiente `NORMATTIVA_MAX_RISPOSTA_CHAR`.

  Il limite vero del client è in **token**, non in caratteri, e il testo
  giuridico italiano tokenizza molto peggio dell'inglese: su un client con
  limite di 25k token per risultato, 20.616 caratteri passano mentre 62.295
  vengono rifiutati — meno di ~2,6 caratteri per token. Da qui il default
  prudenziale: tarare questo valore su una stima ottimistica del rapporto
  caratteri/token riporta esattamente il problema che serve a evitare.
- **Budget di tempo (40 s per chiamata).** `testo_completo` incatena fino a 40
  richieste HTTP: allo scadere del budget il server restituisce il testo raccolto
  fino a quel momento, **dichiarandolo parziale**, invece di far scadere il
  connettore. Dalla 1.7.0 il budget vale anche per le ricerche e per
  `atti_aggiornati`, ripieghi della denominazione compresi (prima: 2 tentativi
  da 30 s per ricerca, oltre il minuto con un ripiego).
- **Paginazione di `atti_aggiornati` applicata dal server.** L'endpoint
  `/ricerca/aggiornati` di Normattiva ignora la paginazione richiesta e
  restituisce sempre l'intero periodo (una finestra di 7 mesi produce ~243.000
  caratteri): il taglio in pagine viene fatto qui.
- **Testo parziale sempre segnalato.** Se la scansione degli articoli si
  interrompe per un errore dell'API (tipicamente il blocco anti-bot HTTP 409) o
  per scadenza del tempo, l'output lo dichiara: un testo troncato non deve mai
  sembrare integrale.
- **Gli errori dell'API riportano il messaggio di Normattiva.** Es. `HTTP 400:
  Numero di atti superiore al limite consentito di 7000, raffinare la ricerca
  (codice 1502)` invece del solo codice di stato.

### Errori intermittenti di Normattiva (dal settembre 2026)

Dal 17/09/2026 `/atto/dettaglio-atto` risponde a intermittenza — su oltre metà
delle richieste, nei giorni peggiori — con un errore generico, a volte HTTP 404 e
a volte HTTP 500:

```json
{"message":"Errore generico della chiamata, riprovare più tardi","code":"1000"}
```

Tradurlo in "articolo non trovato, verifica il numero" porta un modello a
concludere che articoli esistenti non esistono. Il corpo del 404 però distingue
i casi (verificato sull'API il 24/10/2026): un articolo o un allegato che non
esiste ha un messaggio specifico che ripete la richiesta (`idArticolo:...`),
un codice redazionale con la data GU sbagliata dà `Atto non trovato`, e solo il
guasto ha il corpo generico. Quindi:

- **Ogni risposta è classificata una volta sola**: articolo assente (404
  specifico), atto non riconosciuto, errore temporaneo (corpo generico, 5xx,
  timeout, risposte 200 incomplete), blocco anti-bot (409/429), errore
  permanente (400, 500 con un messaggio specifico). Si ritentano solo gli errori
  temporanei: fino a 6 richieste per articolo (0,5 → 1 → 2 s, con jitter),
  annotate su `stderr`. Contro l'anti-bot un solo ritentativo, poi il server si
  ferma e invita ad aspettare: insistere prolunga il blocco.
- **Errori lenti**: un 500 generico che arriva dopo molti secondi non è il guasto
  intermittente, è un testo che Normattiva non riesce a preparare (L. 296/2006,
  art. 1: verificato il 25/12/2026). Dopo due il server si ferma e lo dice.
- **Link al sito ufficiale**: quando il testo di un atto non arriva, l'errore porta
  il link all'atto su normattiva.it, che spesso risponde anche se l'API no.
- **"Non trovato" solo con una risposta certa**: il 404 specifico, oppure, per i
  codici principali (Costituzione, c.c., c.p., c.p.c., c.p.p.), un numero oltre
  l'ultimo articolo. Se Normattiva non risponde, il messaggio è "errore
  temporaneo" e, entro la numerazione nota, dice che l'articolo esiste.
- **Corpo e allegati in ordine**: si passa all'allegato solo se nel corpo
  l'articolo di sicuro non c'è; un errore nel corpo non fa restituire l'articolo
  con lo stesso numero di un allegato.
- **I 404 non vanno in cache** (solo le risposte 200 complete): altrimenti un
  falso "non trovato" resta attaccato all'articolo per tutta la sessione.
- **Date controllate prima della richiesta**, `atti_aggiornati` compreso: una
  data malformata riceve da Normattiva lo stesso errore generico del guasto. Il
  server accetta `AAAA-MM-GG` e converte `gg/mm/aaaa`; il resto è un errore di
  parametro.
- **`testo_completo`** chiude l'atto solo su un 404 specifico. Un articolo che
  non arriva nemmeno ritentando non tronca il testo: gli articoli successivi
  restano e il buco è dichiarato. Blocco anti-bot e budget di tempo fermano la
  scansione con l'avviso "PARZIALE", e il budget di 40 s vale anche per le
  singole richieste (timeout accorciato a quanto resta).
- **`tipo_atto`** viene riportato al valore esatto che l'API vuole (`legge` →
  `LEGGE`, `D.Lgs.` → `DECRETO LEGISLATIVO`, `R.D.L.` → `REGIO DECRETO-LEGGE`,
  `D.Lgt.` → `DECRETO LUOGOTENENZIALE`): scritto in minuscolo la ricerca non
  trovava nulla. I decreti ministeriali stanno quasi sempre come `DECRETO`: se
  `DECRETO MINISTERIALE` non trova nulla si ripiega lì, in tutti i tool di
  ricerca.

`npm run test-guasti` verifica tutto questo contro un finto Normattiva locale che
simula i guasti (deterministico, senza rete; gira anche in CI a ogni push).

## Licenza

Questo progetto è rilasciato come software libero. Le API di Normattiva sono un servizio pubblico dell'Istituto Poligrafico e Zecca dello Stato.
