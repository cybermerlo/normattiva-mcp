#!/usr/bin/env node
/**
 * Test dei GUASTI dell'API Normattiva, contro un finto Normattiva locale.
 *
 * Perché esiste: dal 2026-09-17 l'API risponde a intermittenza con un errore
 * generico — HTTP 404 o 500 con corpo
 *   {"message":"Errore generico della chiamata, riprovare più tardi","code":"1000"}
 * — che il server traduceva in "Articolo N non trovato... Verifica il numero"
 * (e teneva in cache per 6 ore). Il finto Normattiva risponde come l'API vera
 * (verificata il 2026-10-24): 404 con un messaggio specifico per un articolo
 * che non esiste, 404 «Atto non trovato» per un riferimento sbagliato, e il
 * corpo generico solo per i guasti, a comando. Lo smoke test contro l'API vera
 * non può riprodurre i guasti a comando: questo sì, in modo deterministico e
 * senza rete.
 *
 * Avvia build/index.js puntandolo (NORMATTIVA_API_BASE) a un server HTTP locale
 * che risponde secondo un copione per articolo, e verifica via MCP:
 *  - ritentativi con backoff sugli errori temporanei, nessuno sui 404 specifici;
 *  - nessun 404 in cache (una sessione non resta "avvelenata");
 *  - messaggi: "non trovato" solo con un 404 specifico (o oltre la numerazione
 *    nota), errore temporaneo (mai "verifica il numero") quando Normattiva non
 *    risponde, "Atto non trovato" per un riferimento sbagliato;
 *  - vale la prima sezione (corpo, poi allegati) che ha l'articolo: mai un
 *    allegato al posto di un corpo in errore;
 *  - blocco anti-bot: un solo ritentativo e l'invito ad aspettare;
 *  - errori permanenti non ritentati né spacciati per temporanei;
 *  - budget di tempo rispettato anche se Normattiva non risponde;
 *  - date controllate (e convertite) prima di interrogare l'API;
 *  - tipo_atto normalizzato e ripieghi (D.M. → DECRETO) in tutti i tool;
 *  - ricerche e atti_aggiornati: ritentativi, errori dichiarati come tali e
 *    budget di tempo rispettato anche con i ripieghi; date di atti_aggiornati
 *    controllate prima di interrogare l'API;
 *  - testo_completo: niente testo troncato spacciato per completo;
 *  - articoli decimali (452-bis.1, 601.1): campo sottoArticolo1, etichette, URN
 *    della versione storica col decimale, mai la versione di un altro articolo;
 *    per un decimale senza estensione (601.1) nessuna URN, che porterebbe
 *    all'articolo base;
 *  - articolo oltre il tetto di dimensione: diviso in parti (taglio all'inizio
 *    delle «Note all'art.», poi a fine riga), riga di vigenza in ogni parte,
 *    nessuna riga persa o ripetuta, anche seguendo le istruzioni dalla vista di
 *    default (articolo=1, allegato=1) e con un avviso diverso a ogni chiamata;
 *    note=false esclude le note;
 *  - vigenza: dettaglio-atto ignora la data e restituisce il testo di oggi
 *    (verificato il 16/11/2026); il testo storico arriva da dettaglio-atto-urn
 *    con !vig=, e se non arriva il testo di oggi esce con l'avviso, mai con la
 *    data richiesta come se fosse il testo storico.
 *
 * Uso: npm run build && npm run test-guasti
 */
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const GEN = { message: "Errore generico della chiamata, riprovare più tardi", code: "1000" };
const AVVISO_PARTI = "TESTO NON VIGENTE ALLA DATA RICHIESTA";
const R404 = { status: 404, body: GEN };
const R500 = { status: 500, body: GEN };
const R409 = { status: 409, raw: "<html><body>La pagina richiesta e' stata bloccata dai sistemi di protezione</body></html>" };
const HTML200 = { status: 200, raw: "<html><body>Service Unavailable</body></html>" };
const SOSPESA = { sospesa: true }; // Normattiva accetta la connessione ma non risponde
const ATTO_NON_TROVATO = { status: 404, body: { message: "Atto non trovato", code: null } };
// 404 per un articolo (o allegato) che non esiste, come lo dà l'API vera.
const inesistente = (b) => ({
  status: 404,
  body: {
    message: `dataPubblicazioneGazzetta:Sat Jan 01 00:00:00 CET 2000 codiceRedazionale:${b.codiceRedazionale} idArticolo:${b.idArticolo} idSottoArticolo:${b.sottoArticolo ?? 1} idSottoArticolo1:${b.sottoArticolo1 ?? null} flagTipoArticolo:${b.flagTipoArticolo}`,
    code: null,
  },
});

// Articolo nel formato degli allegati (codici) o AKN (corpo dell'atto).
// `extra` aggiunge campi all'atto: metadati (tipo, data e numero, data GU) e la
// versione restituita (articoloDataInizioVigenza / articoloDataFineVigenza).
const artAllegato = (n, testo, extra = {}) => ({
  status: 200,
  body: { code: null, message: null, success: true, data: { atto: {
    titolo: "ATTO DI PROVA", sottoTitolo: "(prova)",
    articoloHtml: `<div class="bodyTesto"><span class="attachment-just-text"><div> Art. ${n}. <br> ${testo} <br></div></span></div>`,
    ...extra,
  } } },
});
const artAkn = (n, testo, extra = {}) => ({
  status: 200,
  body: { code: null, message: null, success: true, data: { atto: {
    titolo: "LEGGE DI PROVA", sottoTitolo: "(prova)",
    articoloHtml: `<div class="bodyTesto"><h2 class="article-num-akn">Art. ${n}</h2><div class="art-comma-div-akn">${testo}</div></div>`,
    ...extra,
  } } },
});
// Versione restituita, nel formato dell'API (AAAAMMGG; "99999999" = senza termine).
const vig = (inizio, fine = "99999999") => ({ articoloDataInizioVigenza: inizio, articoloDataFineVigenza: fine });
// Metadati come li dà l'API, da cui il server compone la URN.
const META_TUS = { tipoProvvedimentoDescrizione: "DECRETO LEGISLATIVO", annoProvvedimento: 1990, meseProvvedimento: 10, giornoProvvedimento: 31, numeroProvvedimento: 346, annoGU: 1990, meseGU: 11, giornoGU: 27 };
const META_CPC = { tipoProvvedimentoDescrizione: "REGIO DECRETO", annoProvvedimento: 1940, meseProvvedimento: 10, giornoProvvedimento: 28, numeroProvvedimento: 1443, annoGU: 1940, meseGU: 10, giornoGU: 28 };
const META_CC = { tipoProvvedimentoDescrizione: "REGIO DECRETO", annoProvvedimento: 1942, meseProvvedimento: 3, giornoProvvedimento: 16, numeroProvvedimento: 262, annoGU: 1942, meseGU: 4, giornoGU: 4 };
// Risposta di dettaglio-atto-urn per un articolo non ancora in vigore alla data
// (l'API vera la dà coi metadati completi dell'atto, data GU compresa).
const nonAncoraVigente = (etichetta, fine, meta) => ({
  status: 200,
  body: { code: null, message: null, success: true, data: { atto: {
    titolo: "ATTO DI PROVA",
    articoloHtml: `<div class="bodyTesto"><span class="attachment-just-text"> ${etichetta}  NON ANCORA ESISTENTE O VIGENTE <br></span></div>`,
    ...meta,
    ...vig("0", fine),
  } } },
});
const attoSenzaTesto = {
  status: 200,
  body: { code: null, message: null, success: true, data: { atto: { titolo: "ATTO SENZA ARTICOLI", articoloHtml: "<div></div>" } } },
};

// Atti noti con la loro data GU: con un'altra data l'API risponde «Atto non trovato».
const DATE_GU = { "090G0294": "1990-08-18" };

// Copione: chiave "codice|idArticolo|flag|sottoArticolo|sottoArticolo1" → risposte in
// sequenza (l'ultima si ripete). Senza copione: 404 specifico, come l'API per un
// articolo inesistente. sottoArticolo1 individua i decimali: 20 = ".1", 30 = ".2".
const copione = new Map();
const chiamate = new Map();
const ultimoCorpo = new Map();
const richieste = []; // tutte le richieste a dettaglio-atto
const ricerche = [];
const k = (codice, id, flag, sotto, sotto1) => `${codice}|${id ?? ""}|${flag ?? ""}|${sotto ?? ""}|${sotto1 ?? ""}`;
const imposta = (chiave, ...risposte) => { copione.set(chiave, risposte); chiamate.set(chiave, 0); };
const conta = (chiave) => chiamate.get(chiave) ?? 0;
const sospese = new Set();
// dettaglio-atto-urn: copione per URN (con !vig); senza copione «atto non trovato», come l'API.
const copioneUrn = new Map();
const urnRichieste = [];
// Ricerca semplice e atti aggiornati: comportamento scelto dal testo cercato o dalla data d'inizio.
const ricercheSemplici = [];
const aggiornati = [];
const ATTO_TROVATO = { codiceRedazionale: "090G0294", dataGU: "1990-08-18", descrizioneAtto: "LEGGE 7 agosto 1990, n. 241" };
const lista = (atti) => ({ status: 200, body: { listaAtti: atti, numeroAttiTrovati: atti.length, paginaCorrente: 1, numeroPagine: 1 } });
const impostaUrn = (urn, ...risposte) => { copioneUrn.set(urn, risposte); };
const contaUrn = (urn) => urnRichieste.filter((u) => u === urn).length;

const server = http.createServer((req, res) => {
  let dati = "";
  req.on("data", (c) => (dati += c));
  req.on("end", () => {
    const body = dati ? JSON.parse(dati) : {};
    let r;
    if (req.url.endsWith("/atto/dettaglio-atto")) {
      richieste.push(body);
      const chiave = k(body.codiceRedazionale, body.idArticolo, body.flagTipoArticolo, body.sottoArticolo, body.sottoArticolo1);
      chiamate.set(chiave, conta(chiave) + 1);
      ultimoCorpo.set(chiave, body);
      const seq = copione.get(chiave);
      if (DATE_GU[body.codiceRedazionale] && DATE_GU[body.codiceRedazionale] !== body.dataGU) r = ATTO_NON_TROVATO;
      else r = seq ? seq[Math.min(conta(chiave) - 1, seq.length - 1)] : inesistente(body);
    } else if (req.url.endsWith("/atto/dettaglio-atto-urn")) {
      urnRichieste.push(body.urn);
      const seq = copioneUrn.get(body.urn);
      r = seq ? seq[Math.min(contaUrn(body.urn) - 1, seq.length - 1)] : { status: 404, body: { message: "atto non trovato", code: "404" } };
    } else if (req.url.endsWith("/ricerca/avanzata")) {
      ricerche.push(body.denominazioneAtto);
      const atti = {
        "LEGGE|241|1990": { codiceRedazionale: "090G0294", dataGU: "1990-08-18", descrizioneAtto: "LEGGE 7 agosto 1990, n. 241" },
        "DECRETO|55|2014": { codiceRedazionale: "14G00067", dataGU: "2014-04-02", descrizioneAtto: "DECRETO 10 marzo 2014, n. 55" },
      };
      if (body.numeroProvvedimento === 999) r = R500;
      else if (body.numeroProvvedimento === 998) r = { status: 400, body: { message: "Parametri di ricerca non validi", code: "1501" } };
      else if (body.numeroProvvedimento === 997) r = SOSPESA;
      else {
        const a = atti[`${body.denominazioneAtto}|${body.numeroProvvedimento}|${body.annoProvvedimento}`];
        r = { status: 200, body: { listaAtti: a ? [a] : [], numeroAttiTrovati: a ? 1 : 0, paginaCorrente: 1, numeroPagine: 1 } };
      }
    } else if (req.url.endsWith("/ricerca/semplice")) {
      ricercheSemplici.push(body.testoRicerca);
      const volte = ricercheSemplici.filter((t) => t === body.testoRicerca).length;
      if (body.testoRicerca === "normattiva sospesa") r = SOSPESA;
      else if (String(body.testoRicerca).includes("in errore")) r = R500;
      else if (body.testoRicerca === "errore alla prima") r = volte === 1 ? R500 : lista([ATTO_TROVATO]);
      else r = lista([ATTO_TROVATO]);
    } else if (req.url.endsWith("/ricerca/aggiornati")) {
      aggiornati.push(body);
      const inizio = String(body.dataInizioAggiornamento).slice(0, 10);
      if (inizio === "2099-01-01") r = SOSPESA;
      else if (inizio === "2098-01-01") r = R500;
      else if (inizio === "2097-01-01") r = { status: 400, body: { message: "La data finale non può essere precedente alla data iniziale", code: "1503" } };
      else r = lista([ATTO_TROVATO]);
    } else {
      r = { status: 404, body: { message: "rotta sconosciuta al finto Normattiva" } };
    }
    if (typeof r === "function") r = r(body);
    if (r.lenta) {
      setTimeout(() => { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify(GEN)); }, r.lenta);
      return;
    }
    if (r.sospesa) {
      sospese.add(res);
      res.on("close", () => sospese.delete(res));
      return;
    }
    res.writeHead(r.status, { "content-type": r.raw ? "text/html" : "application/json" });
    res.end(r.raw ?? JSON.stringify(r.body));
  });
});

let falliti = 0;
function verifica(nome, cond, dettaglio = "") {
  console.log(`${cond ? "✅" : "❌"} ${nome}${cond ? "" : ` — ${dettaglio}`}`);
  if (!cond) falliti++;
}

async function avvia(porta, envExtra = {}, conLog = false) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: conLog ? "pipe" : "ignore",
    env: { ...process.env, NORMATTIVA_API_BASE: `http://127.0.0.1:${porta}`, NORMATTIVA_BACKOFF_MS: "5", ...envExtra },
  });
  // Con conLog il test legge i log del server (stderr).
  let log = "";
  transport.stderr?.on("data", (d) => { log += d; });
  const client = new Client({ name: "test-guasti", version: "1.0.0" });
  await client.connect(transport);
  const chiama = async (args, tool = "dettaglio_atto") => {
    const t0 = Date.now();
    const r = await client.callTool({ name: tool, arguments: args });
    return { testo: (r.content ?? []).map((c) => c.text ?? "").join("\n"), errore: r.isError === true, ms: Date.now() - t0 };
  };
  return { client, chiama, log: () => log };
}

async function main() {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const porta = server.address().port;
  const { client, chiama } = await avvia(porta);
  const CC = "042U0262", CP = "030U1398", TUE = "001G0429";
  const perSezione = (codice, id) => JSON.stringify([0, 1, 2, 3].map((f) => conta(k(codice, id, f))));
  const corto = (r) => r.testo.slice(0, 200).replace(/\n/g, " ");
  let r;

  // Le date entrano nello schema del tool come stringhe, con la loro descrizione.
  const tools = await client.listTools();
  const dv = tools.tools.find((t) => t.name === "dettaglio_atto")?.inputSchema?.properties?.data_vigenza;
  verifica("schema: data_vigenza resta una stringa descritta", dv?.type === "string" && /YYYY-MM-DD/.test(dv?.description ?? ""), JSON.stringify(dv));

  // --- Articolo singolo: ritentativi e messaggi --------------------------------

  // Falsi 404 e 500 generici, poi la risposta vera → articolo restituito.
  imposta(k(CC, 2043, 2), R404, R500, artAllegato(2043, "Qualunque fatto doloso o colposo"));
  r = await chiama({ nome_codice: "codice civile", articolo: 2043 });
  verifica("404/500 generici ritentati fino all'articolo", !r.errore && r.testo.includes("Qualunque fatto doloso") && conta(k(CC, 2043, 2)) === 3, `${conta(k(CC, 2043, 2))} chiamate: ${corto(r)}`);

  // Articolo entro la numerazione del c.c., sempre in errore → errore temporaneo, l'articolo esiste.
  imposta(k(CC, 1218, 2), R404);
  r = await chiama({ nome_codice: "codice civile", articolo: 1218 });
  verifica("c.c. 1218 sempre in errore → 'errore temporaneo' ed 'ESISTE', mai 'verifica il numero'",
    r.errore && r.testo.includes("Errore temporaneo di Normattiva") && r.testo.includes("ESISTE") && !/verifica il numero/i.test(r.testo), corto(r));
  verifica("c.c. 1218: 6 richieste (ritentativi)", conta(k(CC, 1218, 2)) === 6, `${conta(k(CC, 1218, 2))} chiamate`);

  verifica("c.c. 1218 in errore → link all'atto sul sito ufficiale",
    r.testo.includes("https://www.normattiva.it/atto/caricaDettaglioAtto?atto.dataPubblicazioneGazzetta=1942-04-04&atto.codiceRedazionale=042U0262"), r.testo.slice(-200));

  // Nessun 404 in cache: se Normattiva si riprende, la stessa sessione lo vede subito.
  imposta(k(CC, 1218, 2), artAllegato(1218, "Il debitore che non esegue esattamente"));
  r = await chiama({ nome_codice: "codice civile", articolo: 1218 });
  verifica("il 404 non resta in cache", !r.errore && r.testo.includes("Il debitore"), corto(r));

  // Articolo inesistente: 404 specifico → "non trovato" alla prima risposta.
  r = await chiama({ nome_codice: "codice civile", articolo: 9999 });
  verifica("c.c. 9999 (404 specifico) → non trovato, con la numerazione del c.c.", r.errore && r.testo.includes("non trovato") && r.testo.includes("2969"), corto(r));
  verifica("c.c. 9999: una sola richiesta", conta(k(CC, 9999, 2)) === 1, `${conta(k(CC, 9999, 2))} chiamate`);

  // Oltre la numerazione nota e Normattiva in errore: "non trovato" dalla tabella, con 2 richieste.
  imposta(k(CC, 9998, 2), R404);
  r = await chiama({ nome_codice: "codice civile", articolo: 9998 });
  verifica("c.c. 9998 in errore, oltre l'art. 2969 → non trovato con 2 richieste",
    r.errore && r.testo.includes("non trovato") && r.testo.includes("2969") && conta(k(CC, 9998, 2)) === 2, `${conta(k(CC, 9998, 2))} chiamate: ${corto(r)}`);

  // Estensione inesistente (404 specifico) → non trovato, senza ritentare.
  r = await chiama({ nome_codice: "codice civile", articolo: 2043, estensione: "bis" });
  verifica("2043-bis inesistente → non trovato, una richiesta",
    r.errore && r.testo.includes("non trovato") && conta(k(CC, 2043, 2, 2)) === 1, `${conta(k(CC, 2043, 2, 2))} chiamate: ${corto(r)}`);

  // --- Articoli decimali (sottoArticolo1: 20 = ".1", 30 = ".2") ------------------

  imposta(k(CP, 452, 1, 2, 20), artAllegato("452-bis.1", "(Commercio di prodotti inquinanti)."));
  r = await chiama({ nome_codice: "c.p.", articolo: 452, estensione: "bis", decimale: 1 });
  verifica("452-bis.1 con decimale=1 → sottoArticolo 2 + sottoArticolo1 20, etichetta completa",
    !r.errore && r.testo.includes("**Art. 452-bis.1**") && r.testo.includes("prodotti inquinanti") && conta(k(CP, 452, 1, 2, 20)) === 1, corto(r));
  imposta(k(CP, 635, 1, 4, 20), artAllegato("635-quater.1", "(Detenzione, diffusione e installazione abusiva)."));
  r = await chiama({ nome_codice: "c.p.", articolo: 635, estensione: "quater.1" });
  verifica("estensione 'quater.1' → decimale 1", !r.errore && r.testo.includes("**Art. 635-quater.1**") && conta(k(CP, 635, 1, 4, 20)) === 1, corto(r));
  // Metadati del c.p. come li dà l'API (per la URN), e la versione del 601.1 di oggi.
  const META_CP = { tipoProvvedimentoDescrizione: "REGIO DECRETO", annoProvvedimento: 1930, meseProvvedimento: 10, giornoProvvedimento: 19, numeroProvvedimento: 1398, annoGU: 1930, meseGU: 10, giornoGU: 26 };
  imposta(k(CP, 601, 1, 1, 20), artAllegato("601.1", "(Approfittamento della vittima di riduzione in schiavitù).", { ...META_CP, ...vig("20260716") }));
  r = await chiama({ nome_codice: "c.p.", articolo: 601, decimale: 1 });
  verifica("601.1 senza estensione → sottoArticolo 1 + sottoArticolo1 20", !r.errore && r.testo.includes("**Art. 601.1**") && conta(k(CP, 601, 1, 1, 20)) === 1, corto(r));
  const D231 = "001G0293";
  imposta(k(D231, 25, 0, 8, 30), artAkn("25-octies.2", "Delitti in materia di prova."));
  r = await chiama({ nome_codice: "231/2001", articolo: 25, estensione: "octies", decimale: 2 });
  verifica("25-octies.2 nel corpo dell'atto (AKN) → sottoArticolo1 30", !r.errore && r.testo.includes("**Art. 25-octies.2**") && conta(k(D231, 25, 0, 8, 30)) === 1, corto(r));
  r = await chiama({ nome_codice: "c.p.", articolo: 734, decimale: 3 });
  verifica("decimale inesistente (404 specifico) → non trovato, una richiesta, senza la numerazione del c.p.",
    r.errore && r.testo.includes("Articolo 734.3 non trovato") && r.testo.includes("Verifica il numero e il decimale") && !r.testo.includes("ESISTE") &&
      !r.testo.includes("734 (oltre") && conta(k(CP, 734, 1, 1, 40)) === 1, `${conta(k(CP, 734, 1, 1, 40))} chiamate: ${corto(r)}`);
  const primaDec = richieste.length;
  r = await chiama({ nome_codice: "c.p.", decimale: 1 });
  verifica("decimale senza articolo → errore di parametro", r.errore && r.testo.includes("'decimale' richiede anche 'articolo'"), corto(r));
  r = await chiama({ nome_codice: "c.p.", articolo: 452, estensione: "bis.2", decimale: 1 });
  verifica("decimale in contraddizione con l'estensione → errore di parametro", r.errore && r.testo.includes("contraddice"), corto(r));
  r = await chiama({ nome_codice: "TUB", articolo: 114, estensione: "1" });
  verifica("estensione '1' → non riconosciuta, con l'invito a usare decimale=1", r.errore && r.testo.includes("non riconosciuta") && r.testo.includes("decimale=1"), corto(r));
  verifica("errori di parametro sui decimali: nessuna richiesta a Normattiva", richieste.length === primaDec, `${richieste.length - primaDec} richieste`);
  // I parametri dell'articolo si controllano prima di cercare l'atto.
  const primaRic = ricerche.length;
  r = await chiama({ tipo_atto: "LEGGE", numero: 4242, anno: 1990, articolo: 22, estensione: "bis.0" });
  verifica("parametro sbagliato con tipo+numero+anno → errore senza cercare l'atto",
    r.errore && r.testo.includes("'decimale' deve essere un intero") && ricerche.length === primaRic && richieste.length === primaDec, `${ricerche.length - primaRic} ricerche: ${corto(r)}`);

  // --- Articolo oltre il tetto (40.000 caratteri): parti e note --------------------
  //
  // Come l'art. 9 D.Lgs. 47/2026 (~37.000 caratteri di testo e ~15.500 di note):
  // prima veniva troncato e il resto non si leggeva.
  const akn = (n, righe, note = "") => `<div class="bodyTesto"><h2 class="article-num-akn">Art. ${n}</h2><div class="art-comma-div-akn">${righe}</div>` +
    `${note ? `<div class="note-akn"> Note all'art. ${n}: <br>${note}</div>` : ""}</div>`;
  const atto = (html, extra = {}) => ({ status: 200, body: { code: null, message: null, success: true, data: { atto: { titolo: "DECRETO LEGISLATIVO DI PROVA", sottoTitolo: "(prova)", articoloHtml: html, ...extra } } } });
  const righeDi = (n, testo) => Array.from({ length: n }, (_, i) => `${i + 1}) ${testo} numero ${i + 1} ${"x".repeat(90)}`).join("<br>");
  const note200 = Array.from({ length: 200 }, (_, i) => `nota ${i + 1} ${"y".repeat(90)}`).join("<br>");
  const LUNGO = "TESTL001";
  imposta(k(LUNGO, 9, 0), atto(akn(9, righeDi(300, "disposizione"), note200), vig("20260429")));
  const lungo = { codice_redazionale: LUNGO, data_gu: "2026-04-14", articolo: 9 };
  const p1 = await chiama(lungo);
  const p2 = await chiama({ ...lungo, parte: 2 });
  verifica("articolo lungo → parte 1 di 2, entro il tetto, con l'invito a parte=2",
    !p1.errore && p1.testo.includes("**Art. 9** — parte 1 di 2") && p1.testo.length <= 40_000 && p1.testo.includes("parte=2") && !p1.testo.includes("TRONCATA"),
    `${p1.testo.length} car.: ${corto(p1)}`);
  verifica("taglio all'inizio delle note: parte 1 = articolo intero, parte 2 = note",
    p1.testo.includes("300) disposizione") && !p1.testo.includes("Note all'art. 9") && !p2.errore && p2.testo.includes("parte 2 di 2") &&
      p2.testo.includes("Note all'art. 9") && p2.testo.includes("nota 200 ") && !p2.testo.includes("disposizione numero") && p2.testo.includes("È l'ultima"), corto(p2));
  verifica("riga di vigenza e intestazione in ogni parte",
    [p1, p2].every((x) => x.testo.includes("Testo vigente oggi: versione in vigore dal 29/04/2026") && x.testo.includes("DECRETO LEGISLATIVO DI PROVA")), corto(p2));
  r = await chiama({ ...lungo, note: false });
  verifica("note=false → una parte sola, note escluse e dichiarate",
    !r.errore && !r.testo.includes("parte 1") && !r.testo.includes("nota 1 ") && r.testo.includes("300) disposizione") && r.testo.includes("note=false"), corto(r));
  r = await chiama({ ...lungo, parte: 3 });
  verifica("parte inesistente → errore chiaro", r.errore && r.testo.includes("è diviso in 2 parti") && r.testo.includes("parte=3 non esiste"), corto(r));
  r = await chiama({ ...lungo, note: false, parte: 2 });
  verifica("parte 2 senza note → l'articolo sta in una parte sola", r.errore && r.testo.includes("sta in una sola parte (senza le note)"), corto(r));
  r = await chiama({ codice_redazionale: LUNGO, data_gu: "2026-04-14", parte: 2 });
  verifica("parte senza articolo → errore di parametro", r.errore && r.testo.includes("'parte' richiede anche 'articolo'"), corto(r));

  // Senza note e molto lungo: tre parti, a fine riga, che insieme danno tutto il testo.
  imposta(k(LUNGO, 10, 0), atto(akn(10, righeDi(900, "comma")), vig("20260429")));
  const tre = [];
  for (const parte of [1, 2, 3, 4]) tre.push(await chiama({ ...lungo, articolo: 10, parte }));
  const volte = Array.from({ length: 900 }, (_, i) => tre.slice(0, 3).filter((x) => x.testo.includes(`${i + 1}) comma numero ${i + 1} `)).length);
  verifica("articolo di ~100.000 caratteri → 3 parti entro il tetto, ognuna riga per riga",
    tre.slice(0, 3).every((x, i) => !x.errore && x.testo.includes(`parte ${i + 1} di 3`) && x.testo.length <= 40_000) && tre[3].errore,
    tre.map((x) => `${x.testo.length}:${x.errore}`).join(" "));
  verifica("le 3 parti insieme: ogni riga una e una sola volta", volte.every((c) => c === 1),
    `righe mancanti o ripetute: ${volte.map((c, i) => (c === 1 ? null : `${i + 1}×${c}`)).filter(Boolean).slice(0, 10).join(", ")}`);

  // Alla data, con l'avviso: avviso in testa e in fondo a OGNI parte.
  const META_L = { tipoProvvedimentoDescrizione: "DECRETO LEGISLATIVO", annoProvvedimento: 2026, meseProvvedimento: 3, giornoProvvedimento: 27, numeroProvvedimento: 4747, annoGU: 2026, meseGU: 4, giornoGU: 14 };
  imposta(k(LUNGO, 11, 0), atto(akn(11, righeDi(450, "lettera")), { ...META_L, ...vig("20260429") }));
  impostaUrn("urn:nir:stato:decreto.legislativo:2026-03-27;4747~art11!vig=2026-01-01", R500);
  const d1 = await chiama({ ...lungo, articolo: 11, data_vigenza: "2026-01-01" });
  const d2 = await chiama({ ...lungo, articolo: 11, data_vigenza: "2026-01-01", parte: 2 });
  verifica("articolo lungo alla data, versione storica non arrivata: avviso in testa e in fondo a ogni parte",
    [d1, d2].every((x) => !x.errore && x.testo.includes(AVVISO_PARTI) && x.testo.trim().endsWith("non è stato verificato come vigente al 01/01/2026.*")) &&
      d1.testo.includes("parte 1 di 2") && d2.testo.includes("parte 2 di 2"), `${corto(d1)} … ${d2.testo.slice(-200)}`);

  // Vista di default con l'art. 1 lungo: la parte 1 arriva da lì, il seguito con
  // articolo=1 (più allegato=1 per un testo unico), come dice la risposta. Le
  // parti devono combaciare: la vista di default, che ha in più i rinvii in coda,
  // tagliava prima, e chi seguiva le istruzioni non leggeva mai una riga (la 353
  // di 900 nella prova della revisione). Righe corte e di lunghezza varia, perché
  // anche pochi caratteri di differenza nel tetto spostino il taglio.
  const righeVarie = (n, pref) => Array.from({ length: n }, (_, i) => `${pref} riga ${i + 1} ${"x".repeat(20 + ((i * 37) % 70))}`).join("<br>");
  const att = (n, righe) => `<div class="bodyTesto"><span class="attachment-just-text"><div> Art. ${n}. <br> ${righe} <br></div></span></div>`;
  // Legge un articolo come chi segue le istruzioni: la prima chiamata, poi «Per il
  // seguito richiama dettaglio_atto con gli stessi parametri [più …] e parte=N».
  const seguiParti = async (args) => {
    const risposte = [];
    let cur = args;
    for (let i = 0; i < 10; i++) {
      const x = await chiama(cur);
      risposte.push(x);
      const m = /Per il seguito richiama dettaglio_atto con gli stessi parametri(?: più (.+?))? e parte=(\d+)\./.exec(x.testo);
      if (x.errore || !m) break;
      const piu = Object.fromEntries((m[1] ?? "").split(", ").filter(Boolean).map((kv) => kv.split("=")).map(([c, v]) => [c, Number(v)]));
      cur = { ...cur, ...piu, parte: Number(m[2]) };
    }
    return risposte;
  };
  // Righe lette zero volte o più di una, in tutte le risposte.
  const fuoriPosto = (risposte, pref, n) => {
    const volte = new Array(n + 1).fill(0);
    for (const x of risposte) for (const m of x.testo.matchAll(new RegExp(`${pref} riga (\\d+) `, "g"))) volte[Number(m[1])]++;
    return volte.slice(1).map((c, i) => (c === 1 ? null : `${i + 1}×${c}`)).filter(Boolean);
  };
  // Tutte le parti lette: «parte i di N» con N = quante sono, ciascuna entro il tetto.
  const partiInOrdine = (ps) => ps.length >= 2 && ps.every((x, i) => !x.errore && x.testo.includes(`parte ${i + 1} di ${ps.length}`) && x.testo.length <= 40_000);
  const sintesi = (ps, fuori) => `${ps.map((x) => `${x.testo.length}${x.errore ? " errore" : ""}`).join(" | ")}; righe perse o ripetute: ${fuori.slice(0, 10).join(", ") || "nessuna"}; ${corto(ps.at(-1))}`;

  imposta(k("TESTL003", 1, 0), atto(akn(1, righeVarie(1500, "AN")), vig("20250101")));
  imposta(k("TESTL003", 2, 0), atto(akn(2, "secondo articolo")));
  let ps = await seguiParti({ codice_redazionale: "TESTL003", data_gu: "2026-04-14" });
  let fuori = fuoriPosto(ps, "AN", 1500);
  verifica("vista di default, atto normale: parte 1, poi articolo=1 e parte=2, 3: ogni riga una e una sola volta",
    partiInOrdine(ps) && ps[0].testo.includes("L'atto contiene più articoli") && ps[0].testo.includes("articolo=1 e parte=2") && fuori.length === 0, sintesi(ps, fuori));

  // Testo unico in allegato: il seguito vuole anche allegato=1.
  imposta(k("TESTL005", 1, 0), atto(akn(1, "È approvato il testo unico allegato.")));
  imposta(k("TESTL005", 1, 1), atto(att(1, righeVarie(1500, "TU")), vig("20250101")));
  ps = await seguiParti({ codice_redazionale: "TESTL005", data_gu: "2026-04-14" });
  fuori = fuoriPosto(ps, "TU", 1500);
  verifica("vista di default, testo unico in allegato: seguito con articolo=1, allegato=1, ogni riga una e una sola volta",
    partiInOrdine(ps) && ps[0].testo.includes("approva un testo unico") && ps[0].testo.includes("articolo=1, allegato=1 e parte=2") && fuori.length === 0, sintesi(ps, fuori));

  // Con nome_codice (qui quello con la nota più lunga) e alla data, con la
  // versione storica che non arriva per motivi diversi da una chiamata all'altra
  // (errore temporaneo, poi blocco anti-bot): l'avviso cambia, le parti no.
  const LF = "042U0267";
  const META_LF = { tipoProvvedimentoDescrizione: "REGIO DECRETO", annoProvvedimento: 1942, meseProvvedimento: 3, giornoProvvedimento: 16, numeroProvvedimento: 267, annoGU: 1942, meseGU: 4, giornoGU: 6 };
  imposta(k(LF, 1, 1), atto(att(1, righeVarie(1500, "LF")), { ...META_LF, ...vig("20220715") }));
  impostaUrn("urn:nir:stato:regio.decreto:1942-03-16;267:1~art1!vig=2020-01-01", R500, R500, R500, R409);
  ps = await seguiParti({ nome_codice: "legge fallimentare", data_vigenza: "2020-01-01" });
  fuori = fuoriPosto(ps, "LF", 1500);
  verifica("vista di default con nome_codice, alla data, avviso diverso fra le chiamate: ogni riga una e una sola volta",
    partiInOrdine(ps) && ps.every((x) => x.testo.includes("Legge fallimentare") && x.testo.includes(AVVISO_PARTI)) &&
      ps[0].testo.includes("errore temporaneo di Normattiva") && ps.at(-1).testo.includes("bloccate dalla protezione anti-bot") && fuori.length === 0, sintesi(ps, fuori));

  // testo_completo con note=false: le note di ogni articolo escluse.
  imposta(k("TESTL004", 1, 0), atto(akn(1, "primo articolo", "nota del primo")));
  imposta(k("TESTL004", 2, 0), atto(akn(2, "secondo articolo", "nota del secondo")));
  r = await chiama({ codice_redazionale: "TESTL004", data_gu: "2026-04-14", testo_completo: true });
  const conNote = !r.errore && r.testo.includes("nota del primo") && r.testo.includes("nota del secondo");
  r = await chiama({ codice_redazionale: "TESTL004", data_gu: "2026-04-14", testo_completo: true, note: false });
  verifica("testo_completo: note in coda di default, escluse con note=false",
    conNote && !r.errore && r.testo.includes("primo articolo") && r.testo.includes("secondo articolo") && !r.testo.includes("nota del") && r.testo.includes("note=false"), corto(r));

  // Atto senza numerazione nota, articolo sempre in errore → errore temporaneo. Anche
  // con l'art. 1 in cache (vista di default): il riscontro sull'art. 1 non c'è più.
  imposta(k(TUE, 1, 0), artAkn(1, "Ambito di applicazione"));
  await chiama({ nome_codice: "TU edilizia" });
  imposta(k(TUE, 16, 0), R404);
  r = await chiama({ nome_codice: "TU edilizia", articolo: 16 });
  verifica("TU edilizia 16 sempre in errore → errore temporaneo, mai 'verifica'",
    r.errore && r.testo.includes("Errore temporaneo di Normattiva") && r.testo.includes("NON indica che l'articolo non esista") && !/verifica/i.test(r.testo) && conta(k(TUE, 16, 0)) === 6,
    `${conta(k(TUE, 16, 0))} chiamate: ${corto(r)}`);

  // 200 con pagina HTML (risposta incompleta) → ritentato.
  imposta(k(CP, 575, 1), HTML200, artAllegato(575, "Chiunque cagiona la morte di un uomo"));
  r = await chiama({ nome_codice: "codice penale", articolo: 575 });
  verifica("200 incompleto (HTML) ritentato", !r.errore && r.testo.includes("morte di un uomo") && conta(k(CP, 575, 1)) === 2, corto(r));

  // Errore 500 generico persistente su un codice noto → errore temporaneo.
  imposta(k(CP, 640, 1), R500);
  r = await chiama({ nome_codice: "c.p.", articolo: 640 });
  verifica("c.p. 640 sempre 500 → errore temporaneo", r.errore && r.testo.includes("Errore temporaneo") && !/verifica il numero/i.test(r.testo), corto(r));

  // --- Atti generici: corpo e allegati -----------------------------------------

  // Corpo sempre in errore: ci si ferma lì (6 richieste), gli allegati non si toccano.
  imposta(k("TEST0002", 5, 0), R404);
  r = await chiama({ codice_redazionale: "TEST0002", data_gu: "2020-01-01", articolo: 5 });
  verifica("corpo in errore → errore temporaneo, allegati non interrogati",
    perSezione("TEST0002", 5) === "[6,0,0,0]" && r.errore && r.testo.includes("Errore temporaneo"), `${perSezione("TEST0002", 5)} ${corto(r)}`);

  // Un errore nel corpo non fa restituire l'articolo omonimo dell'allegato.
  imposta(k("TEST0003", 2, 0), R500, artAkn(2, "testo del corpo"));
  imposta(k("TEST0003", 2, 1), artAllegato(2, "testo dell'allegato"));
  r = await chiama({ codice_redazionale: "TEST0003", data_gu: "2020-01-01", articolo: 2 });
  verifica("500 sul corpo ritentato: art. 2 del corpo, non quello dell'allegato",
    !r.errore && r.testo.includes("testo del corpo") && !r.testo.includes("testo dell'allegato") && conta(k("TEST0003", 2, 1)) === 0, `${perSezione("TEST0003", 2)} ${corto(r)}`);

  // Articolo assente dal corpo, allegato 1 sempre in errore → errore temporaneo, non "non trovato".
  imposta(k("TEST0008", 5, 1), R500);
  r = await chiama({ codice_redazionale: "TEST0008", data_gu: "2020-01-01", articolo: 5 });
  verifica("allegato in errore dopo il corpo senza l'articolo → errore temporaneo",
    r.errore && r.testo.includes("Errore temporaneo") && !r.testo.includes("non trovato") && perSezione("TEST0008", 5) === "[1,6,0,0]", `${perSezione("TEST0008", 5)} ${corto(r)}`);

  // Articolo nell'allegato 2: corpo e allegato 1 rispondono "non esiste", una richiesta ciascuno.
  imposta(k("TEST0009", 7, 2), artAllegato(7, "settimo articolo dell'allegato"));
  r = await chiama({ codice_redazionale: "TEST0009", data_gu: "2020-01-01", articolo: 7 });
  verifica("articolo nell'allegato 2 trovato con 3 richieste",
    !r.errore && r.testo.includes("settimo articolo") && r.testo.includes("dall'allegato 2") && perSezione("TEST0009", 7) === "[1,1,1,0]", `${perSezione("TEST0009", 7)} ${corto(r)}`);

  // Riferimento sbagliato (data dell'atto invece della data GU) → «Atto non trovato», una richiesta.
  const prima = richieste.length;
  r = await chiama({ codice_redazionale: "090G0294", data_gu: "1990-08-07", articolo: 22 });
  verifica("«Atto non trovato» → riferimento da verificare, una richiesta, niente 'disservizio'",
    r.errore && r.testo.includes("Atto non trovato") && r.testo.includes("data_gu") && !/disservizio|temporaneo/i.test(r.testo) && richieste.length - prima === 1,
    `${richieste.length - prima} richieste: ${corto(r)}`);

  // Errore permanente (500 con un messaggio specifico) → non ritentato, non "temporaneo".
  imposta(k("TEST0007", 5, 0), { status: 500, body: { message: "Formato data non valido: dataGU", code: null } });
  r = await chiama({ codice_redazionale: "TEST0007", data_gu: "2020-01-01", articolo: 5 });
  verifica("500 specifico → una richiesta, errore permanente",
    r.errore && r.testo.includes("Formato data non valido") && r.testo.includes("Ritentare non cambia") && !r.testo.includes("temporaneo") && perSezione("TEST0007", 5) === "[1,0,0,0]",
    `${perSezione("TEST0007", 5)} ${corto(r)}`);

  // --- Allegato esplicito diverso dalla sezione del codice ---------------------

  r = await chiama({ nome_codice: "codice civile", allegato: 1, articolo: 50 });
  verifica("c.c. con allegato=1 (preleggi), art. 50 assente → non trovato, senza la numerazione del c.c.",
    r.errore && r.testo.includes("non trovato") && !r.testo.includes("ESISTE") && !r.testo.includes("2969") && r.testo.includes("allegato 1"), corto(r));
  imposta(k(CC, 40, 1), R404);
  r = await chiama({ nome_codice: "codice civile", allegato: 1, articolo: 40 });
  verifica("c.c. con allegato=1 in errore → errore temporaneo, senza 'ESISTE'",
    r.errore && r.testo.includes("Errore temporaneo") && !r.testo.includes("ESISTE"), corto(r));

  // --- Blocco anti-bot ----------------------------------------------------------

  imposta(k(CC, 2045, 2), R409);
  r = await chiama({ nome_codice: "codice civile", articolo: 2045 });
  verifica("409 su sezione fissa → 2 richieste e invito ad attendere",
    r.errore && conta(k(CC, 2045, 2)) === 2 && r.testo.includes("bloccando") && /attendi/i.test(r.testo) && !r.testo.includes("anche subito"),
    `${conta(k(CC, 2045, 2))} chiamate: ${corto(r)}`);
  imposta(k("TEST0010", 5, 0), R409);
  r = await chiama({ codice_redazionale: "TEST0010", data_gu: "2020-01-01", articolo: 5 });
  verifica("409 esplorando le sezioni → ci si ferma al corpo (2 richieste)",
    r.errore && perSezione("TEST0010", 5) === "[2,0,0,0]" && r.testo.includes("bloccando"), `${perSezione("TEST0010", 5)} ${corto(r)}`);

  // --- Date ---------------------------------------------------------------------

  const primaData = richieste.length;
  r = await chiama({ nome_codice: "codice civile", articolo: 2043, data_vigenza: "2020/01/01" });
  verifica("data_vigenza malformata → errore di parametro, nessuna richiesta a Normattiva",
    r.errore && r.testo.includes("data non valida") && richieste.length === primaData, `${richieste.length - primaData} richieste: ${corto(r)}`);
  // La data convertita finisce nella URN della versione storica (dettaglio-atto non la usa).
  imposta(k(CC, 2044, 2), artAllegato(2044, "Non è responsabile chi cagiona il danno per legittima difesa", META_CC));
  const URN_2044 = "urn:nir:stato:regio.decreto:1942-03-16;262:2~art2044!vig=2020-03-01";
  impostaUrn(URN_2044, artAllegato(2044, "Non è responsabile chi cagiona il danno per legittima difesa", { ...META_CC, ...vig("19420421") }));
  r = await chiama({ nome_codice: "codice civile", articolo: 2044, data_vigenza: "1/3/2020" });
  verifica("data_vigenza gg/mm/aaaa convertita in AAAA-MM-GG (nella URN con !vig)",
    !r.errore && contaUrn(URN_2044) === 1 && r.testo.includes("Testo vigente al 01/03/2020"), `${JSON.stringify(urnRichieste.slice(-2))} ${corto(r)}`);
  r = await chiama({ nome_codice: "codice civile", articolo: 2044, data_vigenza: "2023-02-30" });
  verifica("data impossibile (30 febbraio) rifiutata", r.errore && r.testo.includes("data non valida"), corto(r));

  // --- Vigenza: il testo alla data richiesta --------------------------------------
  //
  // dettaglio-atto restituisce sempre il testo di oggi (qui: TUS art. 48 dopo il
  // D.Lgs. 139/2024, versione 01/01/2025-31/12/2026, come l'API vera il 16/11/2026).
  const TUS = "090G0384";
  const AVVISO = "TESTO NON VIGENTE ALLA DATA RICHIESTA";
  const TUS48_OGGI = "1. ((COMMA ABROGATO DAL D.LGS. 18 SETTEMBRE 2024, N. 139)) 4-bis. testo di oggi";
  const TUS48_STORICO = "1. Gli ufficiali dello stato civile devono trasmettere all'ufficio del registro";
  const URN_TUS48 = "urn:nir:stato:decreto.legislativo:1990-10-31;346:1~art48!vig=2024-01-02";
  imposta(k(TUS, 48, 1), artAllegato(48, TUS48_OGGI, { ...META_TUS, ...vig("20250101", "20261231") }));

  // Normattiva ignora la data e la versione storica non arriva → avviso, mai "vigente al".
  impostaUrn(URN_TUS48, R500);
  r = await chiama({ nome_codice: "testo unico successioni", articolo: 48, data_vigenza: "2024-01-02" });
  verifica("testo di oggi senza versione storica → avviso esplicito, non 'Testo vigente al'",
    !r.errore && r.testo.includes(AVVISO) && r.testo.includes("02/01/2024") && r.testo.includes("quello vigente OGGI") &&
      !r.testo.includes("Testo vigente al 02/01/2024") && !r.testo.includes("vigenza: 2024-01-02"), corto(r));
  verifica("avviso: indica la versione restituita, gli atti successivi citati e dove verificare",
    r.testo.includes("in vigore dal 01/01/2025 al 31/12/2026") && r.testo.includes("18 SETTEMBRE 2024, N. 139") &&
      r.testo.includes(`https://www.normattiva.it/uri-res/N2Ls?${URN_TUS48}`), r.testo.slice(0, 900));
  verifica("avviso ripetuto anche in fondo al testo", r.testo.trim().endsWith("non è stato verificato come vigente al 02/01/2024.*"), r.testo.slice(-200));
  verifica("versione storica chiesta per URN con !vig, 3 tentativi sull'errore temporaneo", contaUrn(URN_TUS48) === 3, `${contaUrn(URN_TUS48)} richieste`);

  // La versione storica arriva → è quella che si restituisce, con le sue date.
  impostaUrn(URN_TUS48, artAllegato(48, TUS48_STORICO, { ...META_TUS, ...vig("19910101", "20241002") }));
  r = await chiama({ nome_codice: "testo unico successioni", articolo: 48, data_vigenza: "2024-01-02" });
  verifica("versione storica per URN → testo al 02/01/2024, con le date della versione e la fonte",
    !r.errore && r.testo.includes(TUS48_STORICO) && !r.testo.includes("18 SETTEMBRE 2024") && !r.testo.includes(AVVISO) &&
      r.testo.includes("Testo vigente al 02/01/2024: versione in vigore dal 01/01/1991 al 02/10/2024") && r.testo.includes(URN_TUS48), corto(r));

  // La versione di oggi comprende già la data → nessuna richiesta per URN.
  const urnPrima = urnRichieste.length;
  r = await chiama({ nome_codice: "testo unico successioni", articolo: 48, data_vigenza: "2025-06-01" });
  verifica("versione di oggi che comprende la data → stesso testo, nessuna URN",
    !r.errore && r.testo.includes("Testo vigente al 01/06/2025: versione in vigore dal 01/01/2025 al 31/12/2026") && r.testo.includes("4-bis. testo di oggi") &&
      urnRichieste.length === urnPrima, `${urnRichieste.length - urnPrima} URN: ${corto(r)}`);

  // Senza data: testo di oggi, con la versione; se finisce, si dice da quando cambia.
  imposta(k("TEST0023", 1, 0), artAkn(1, "articolo che cambierà", vig("20200101", "20991231")));
  r = await chiama({ codice_redazionale: "TEST0023", data_gu: "2020-01-01", articolo: 1 });
  verifica("senza data: 'Testo vigente oggi' con la versione e la data da cui cambia",
    !r.errore && r.testo.includes("Testo vigente oggi: versione in vigore dal 01/01/2020 al 31/12/2099") && r.testo.includes('data_vigenza="2100-01-01"') && urnRichieste.length === urnPrima, corto(r));

  // Alla data l'articolo non c'era ancora: risposta, non errore, e niente testo di oggi.
  imposta(k("040U1443", 183, 1, 2), artAllegato("183-bis", "Passaggio dal rito ordinario al rito sommario", { ...META_CPC, ...vig("20140913") }));
  impostaUrn("urn:nir:stato:regio.decreto:1940-10-28;1443:1~art183bis!vig=2000-01-01", nonAncoraVigente("CODICE DI PROCEDURA CIVILE-art. 183 bis", "20140912", META_CPC));
  r = await chiama({ nome_codice: "c.p.c.", articolo: 183, estensione: "bis", data_vigenza: "2000-01-01" });
  verifica("articolo non ancora in vigore alla data → detto, con la data di decorrenza, senza il testo di oggi",
    !r.errore && r.testo.includes("non era ancora in vigore") && r.testo.includes("13/09/2014") && !r.testo.includes("rito sommario"), corto(r));

  // Normattiva non dichiara le date e la URN non si può comporre: controllo euristico.
  imposta(k("TEST0020", 3, 0), artAkn(3, "Testo modificato dal D.Lgs. 18 settembre 2024, n. 139."));
  r = await chiama({ codice_redazionale: "TEST0020", data_gu: "2020-01-01", articolo: 3, data_vigenza: "2021-05-01" });
  verifica("vigenza non dichiarata + atto successivo citato → 'VIGENZA NON VERIFICATA' e l'atto citato",
    !r.errore && r.testo.includes("VIGENZA NON VERIFICATA") && r.testo.includes("18 settembre 2024, n. 139") && r.testo.includes("quasi certamente NON") && !r.testo.includes("Testo vigente al"), corto(r));

  // La URN individua due atti (una ripubblicazione): vale quello con la data GU giusta.
  const META_448 = { tipoProvvedimentoDescrizione: "LEGGE", annoProvvedimento: 2001, meseProvvedimento: 12, giornoProvvedimento: 28, numeroProvvedimento: 448 };
  imposta(k("TEST0021", 2, 0), artAkn(2, "testo di oggi", { ...META_448, annoGU: 2001, meseGU: 12, giornoGU: 29, ...vig("20050101") }));
  const urn448 = "urn:nir:stato:legge:2001-12-28;448~art2!vig=2003-01-01";
  const voce = (testo, gu, v) => artAkn(2, testo, { ...META_448, ...gu, ...v }).body.data.atto;
  impostaUrn(urn448, { status: 200, body: { code: null, message: null, success: true, data: { atto: null, lista: [
    voce("testo della ripubblicazione", { annoGU: 2002, meseGU: 1, giornoGU: 30 }, vig("0")),
    voce("testo originale del 2002", { annoGU: 2001, meseGU: 12, giornoGU: 29 }, vig("20020101", "20041231")),
  ] } } });
  r = await chiama({ codice_redazionale: "TEST0021", data_gu: "2001-12-29", articolo: 2, data_vigenza: "2003-01-01" });
  verifica("URN con due atti → quello con la data GU dell'atto chiesto",
    !r.errore && r.testo.includes("testo originale del 2002") && !r.testo.includes("ripubblicazione") && r.testo.includes("Testo vigente al 01/01/2003"), corto(r));

  // testo_completo alla data: ogni articolo con la sua versione, e il riepilogo in testa.
  const META_T22 = { tipoProvvedimentoDescrizione: "LEGGE", annoProvvedimento: 2010, meseProvvedimento: 1, giornoProvvedimento: 1, numeroProvvedimento: 1, annoGU: 2010, meseGU: 1, giornoGU: 2 };
  const urn22 = (n) => `urn:nir:stato:legge:2010-01-01;1~art${n}!vig=2015-01-01`;
  imposta(k("TEST0022", 1, 0), artAkn(1, "primo mai modificato", { ...META_T22, ...vig("20100103") }));
  imposta(k("TEST0022", 2, 0), artAkn(2, "secondo di oggi", { ...META_T22, ...vig("20200101") }));
  imposta(k("TEST0022", 3, 0), artAkn(3, "terzo di oggi", { ...META_T22, ...vig("20200101") }));
  imposta(k("TEST0022", 4, 0), artAkn(4, "quarto aggiunto nel 2020", { ...META_T22, ...vig("20200101") }));
  impostaUrn(urn22(2), artAkn(2, "secondo del 2015", { ...META_T22, ...vig("20100103", "20191231") }));
  impostaUrn(urn22(3), R500);
  impostaUrn(urn22(4), nonAncoraVigente("LEGGE-art. 4", "20191231", META_T22));
  r = await chiama({ codice_redazionale: "TEST0022", data_gu: "2010-01-02", testo_completo: true, data_vigenza: "2015-01-01" });
  verifica("testo_completo alla data: storico dove serve, avviso sull'art. 3, art. 4 omesso",
    !r.errore && r.testo.includes("primo mai modificato") && r.testo.includes("secondo del 2015") && !r.testo.includes("secondo di oggi") &&
      r.testo.includes(`${AVVISO} per l'art. 3`) && r.testo.includes("Testo di OGGI") && r.testo.includes("terzo di oggi") &&
      !r.testo.includes("quarto aggiunto") && r.testo.includes("non era ancora in vigore l'art. 4"), r.testo.slice(0, 1200));

  // trova_atto_specifico con data: il rinvio a dettaglio_atto porta la data.
  r = await chiama({ tipo_atto: "LEGGE", numero: 241, anno: 1990, data_vigenza: "2004-01-01" }, "trova_atto_specifico");
  verifica("trova_atto_specifico: il rinvio a dettaglio_atto include data_vigenza",
    !r.errore && r.testo.includes('data_gu="1990-08-18", data_vigenza="2004-01-01"'), corto(r));

  // Atti di prova per i casi che seguono: LEGGE 1° gennaio 20NN, n. NN (GU il giorno dopo).
  const meta = (nn) => ({ tipoProvvedimentoDescrizione: "LEGGE", annoProvvedimento: 2000 + nn, meseProvvedimento: 1, giornoProvvedimento: 1, numeroProvvedimento: nn, annoGU: 2000 + nn, meseGU: 1, giornoGU: 2 });
  const urnDi = (nn, art) => `urn:nir:stato:legge:${2000 + nn}-01-01;${nn}~art${art}!vig=2015-01-01`;
  const guDi = (nn) => `${2000 + nn}-01-02`;

  // La URN restituisce un altro articolo (qui: l'estensione persa) → avviso, non quel testo.
  imposta(k("TEST0030", 5, 0, 2), artAkn("5-bis", "testo di oggi del 5-bis", { ...meta(30), ...vig("20200101") }));
  impostaUrn(urnDi(30, "5bis"), artAkn(5, "testo dell'art. 5 del 2015", { ...meta(30), ...vig("20100103", "20191231") }));
  r = await chiama({ codice_redazionale: "TEST0030", data_gu: guDi(30), articolo: 5, estensione: "bis", data_vigenza: "2015-01-01" });
  verifica("URN che restituisce un altro articolo → avviso col testo di oggi, mai l'altro articolo",
    !r.errore && r.testo.includes(AVVISO) && r.testo.includes("un altro articolo") && r.testo.includes("testo di oggi del 5-bis") &&
      !r.testo.includes("testo dell'art. 5 del 2015"), corto(r));

  // Un atto solo per URN, senza data GU nella risposta: si accetta. Il testo di
  // oggi non dichiara date: non si può dire che sia diverso da quello storico.
  imposta(k("TEST0031", 1, 0), artAkn(1, "testo di oggi senza date", meta(31)));
  const { annoGU: _a, meseGU: _m, giornoGU: _g, ...senzaGU } = meta(31);
  impostaUrn(urnDi(31, 1), artAkn(1, "testo del 2015", { ...senzaGU, ...vig("20110301", "20191231") }));
  r = await chiama({ codice_redazionale: "TEST0031", data_gu: guDi(31), articolo: 1, data_vigenza: "2015-01-01" });
  verifica("URN con un solo atto senza data GU → versione storica accettata",
    !r.errore && r.testo.includes("testo del 2015") && r.testo.includes("Testo vigente al 01/01/2015") && !r.testo.includes(AVVISO), corto(r));
  verifica("versione storica con testo di oggi senza date → non dice che il testo di oggi è diverso",
    !r.testo.includes("il testo vigente oggi è diverso"), r.testo.slice(0, 600));

  // testo_completo: al primo 409 su una URN non si chiedono altre versioni.
  for (let n = 1; n <= 10; n++) {
    imposta(k("TEST0032", n, 0), artAkn(n, `testo di oggi ${n}`, { ...meta(32), ...vig("20200101") }));
    impostaUrn(urnDi(32, n), artAkn(n, `storico ${n}`, { ...meta(32), ...vig("20120103", "20191231") }));
  }
  impostaUrn(urnDi(32, 1), R409);
  r = await chiama({ codice_redazionale: "TEST0032", data_gu: guDi(32), testo_completo: true, data_vigenza: "2015-01-01" });
  const dopoBlocco = [7, 8, 9, 10].map((n) => contaUrn(urnDi(32, n)));
  verifica("testo_completo alla data: blocco anti-bot su una URN → nessuna URN nei gruppi successivi",
    dopoBlocco.every((c) => c === 0) && contaUrn(urnDi(32, 1)) === 2, `${JSON.stringify(dopoBlocco)}, art. 1: ${contaUrn(urnDi(32, 1))}`);
  verifica("testo_completo alla data: dopo il blocco testo di oggi con avviso e invito ad attendere",
    !r.errore && r.testo.includes("storico 2") && r.testo.includes("testo di oggi 7") && r.testo.includes(`${AVVISO} per gli artt. 1, 7, 8, 9, 10`) &&
      r.testo.includes("non prolungare il blocco"), r.testo.slice(0, 900));

  // testo_completo: scansione già fermata da un 409 → nessuna richiesta per URN.
  imposta(k("TEST0033", 1, 0), artAkn(1, "uno", { ...meta(33), ...vig("20200101") }));
  imposta(k("TEST0033", 2, 0), artAkn(2, "due", { ...meta(33), ...vig("20200101") }));
  imposta(k("TEST0033", 3, 0), R409);
  r = await chiama({ codice_redazionale: "TEST0033", data_gu: guDi(33), testo_completo: true, data_vigenza: "2015-01-01" });
  const urn33 = urnRichieste.filter((u) => u.startsWith("urn:nir:stato:legge:2033-01-01;33")).length;
  verifica("testo_completo alla data: scansione bloccata → nessuna URN, avviso con invito ad attendere",
    urn33 === 0 && !r.errore && r.testo.includes(AVVISO) && r.testo.includes("mezzo minuto"), `${urn33} URN: ${r.testo.slice(0, 600)}`);

  // Testo di oggi vuoto: con la data si chiede comunque la versione storica.
  imposta(k("TEST0034", 2, 0), { status: 200, body: { code: null, message: null, success: true, data: { atto: { titolo: "ATTO DI PROVA", articoloHtml: "<div></div>", ...meta(34) } } } });
  impostaUrn(urnDi(34, 2), artAkn(2, "testo storico dell'art. 2", { ...meta(34), ...vig("20140101", "20191231") }));
  r = await chiama({ codice_redazionale: "TEST0034", data_gu: guDi(34), articolo: 2, data_vigenza: "2015-01-01" });
  verifica("testo di oggi vuoto + data → versione storica per URN",
    !r.errore && r.testo.includes("testo storico dell'art. 2") && r.testo.includes("Testo vigente al 01/01/2015"), corto(r));
  r = await chiama({ codice_redazionale: "TEST0034", data_gu: guDi(34), articolo: 2 });
  verifica("testo di oggi vuoto senza data → 'non è disponibile', nessuna URN", !r.errore && r.testo.includes("non è disponibile") && contaUrn(urnDi(34, 2)) === 1, corto(r));

  // Riepilogo di testo_completo: date non dichiarate → "non verificata", non "non vigente".
  imposta(k("TEST0035", 1, 0), artAkn(1, "uno senza date", meta(35)));
  imposta(k("TEST0035", 2, 0), artAkn(2, "due del 2020", { ...meta(35), ...vig("20200101") }));
  impostaUrn(urnDi(35, 1), R500);
  impostaUrn(urnDi(35, 2), R500);
  r = await chiama({ codice_redazionale: "TEST0035", data_gu: guDi(35), testo_completo: true, data_vigenza: "2015-01-01" });
  verifica("riepilogo: 'VIGENZA NON VERIFICATA' per l'art. senza date, 'NON VIGENTE' per l'altro",
    !r.errore && r.testo.includes("VIGENZA NON VERIFICATA per l'art. 1") && r.testo.includes(`${AVVISO} per l'art. 2`), r.testo.slice(0, 900));

  // Articolo non ancora in vigore: restano i rinvii in coda.
  imposta(k("TEST0036", 1, 0), artAkn(1, "primo", { ...meta(36), ...vig("20200101") }));
  imposta(k("TEST0036", 2, 0), artAkn(2, "secondo", { ...meta(36), ...vig("20200101") }));
  impostaUrn(urnDi(36, 1), nonAncoraVigente("LEGGE-art. 1", "20191231", meta(36)));
  r = await chiama({ codice_redazionale: "TEST0036", data_gu: guDi(36), data_vigenza: "2015-01-01" });
  verifica("art. 1 non ancora in vigore → detto, con il rinvio ad articolo=N in coda",
    !r.errore && r.testo.includes("non era ancora in vigore") && r.testo.includes("L'atto contiene più articoli") && !r.testo.includes("primo"), corto(r));

  // testo_completo senza data: una data di fine già passata non annuncia un cambiamento.
  imposta(k("TEST0037", 1, 0), artAkn(1, "uno", vig("20100101", "20201231")));
  imposta(k("TEST0037", 2, 0), artAkn(2, "due", vig("20100101")));
  r = await chiama({ codice_redazionale: "TEST0037", data_gu: guDi(37), testo_completo: true });
  verifica("testo_completo senza data: fine già passata → invito a verificare, non 'il testo cambia'",
    !r.errore && r.testo.includes("verifica che sia ancora il testo vigente") && !r.testo.includes("il testo cambia"), r.testo.slice(0, 600));

  // --- Vigenza degli articoli decimali --------------------------------------------
  //
  // Il decimale va in coda alla URN (~art270quinquies.1, verificato l'11/12/2026).
  // Se la risposta per URN è di un altro articolo (il 270-quinquies col decimale
  // perso, o il 601 per il 601.1, come fa Normattiva senza estensione), quel testo
  // non deve MAI passare per la versione storica dell'articolo chiesto.
  imposta(k(CP, 270, 1, 5, 20), artAllegato("270-quinquies.1", "(Finanziamento di condotte con finalità di terrorismo). testo di oggi", { ...META_CP, ...vig("20160824") }));
  const urn270 = (data) => `urn:nir:stato:regio.decreto:1930-10-19;1398:1~art270quinquies.1!vig=${data}`;
  impostaUrn(urn270("2015-06-01"), artAllegato("270-quinquies", "(Addestramento ad attività con finalità di terrorismo anche internazionale).", { ...META_CP, ...vig("20150220", "20160823") }));
  r = await chiama({ nome_codice: "c.p.", articolo: 270, estensione: "quinquies", decimale: 1, data_vigenza: "2015-06-01" });
  verifica("decimale alla data: la URN ha il decimale in coda", contaUrn(urn270("2015-06-01")) === 1, JSON.stringify(urnRichieste.slice(-2)));
  verifica("decimale alla data: la versione storica del 270-quinquies NON passa per quella del 270-quinquies.1",
    !r.errore && r.testo.includes(AVVISO) && r.testo.includes("un altro articolo") && r.testo.includes("testo di oggi") && !r.testo.includes("Addestramento"), r.testo.slice(0, 900));
  verifica("decimale alla data: nessun link alla URN che dà l'altro articolo",
    !r.testo.includes(urn270("2015-06-01")) && r.testo.includes("normattiva.it (testo multivigente)"), r.testo.slice(0, 900));
  impostaUrn(urn270("2010-01-01"), nonAncoraVigente("Codice Penale-art. 270 quinquies.1", "20160823", META_CP));
  r = await chiama({ nome_codice: "c.p.", articolo: 270, estensione: "quinquies", decimale: 1, data_vigenza: "2010-01-01" });
  verifica("decimale non ancora in vigore alla data → detto, con la decorrenza, senza il testo di oggi",
    !r.errore && r.testo.includes("non era ancora in vigore") && r.testo.includes("art. 270-quinquies.1") && r.testo.includes("24/08/2016") && !r.testo.includes("testo di oggi"), corto(r));

  // Versione storica giusta (AKN, corpo dell'atto): 25-octies.1 D.Lgs. 231/2001 al 2022.
  const META_231 = { tipoProvvedimentoDescrizione: "DECRETO LEGISLATIVO", annoProvvedimento: 2001, meseProvvedimento: 6, giornoProvvedimento: 8, numeroProvvedimento: 231, annoGU: 2001, meseGU: 6, giornoGU: 19 };
  imposta(k(D231, 25, 0, 8, 20), artAkn("25-octies.1", "testo di oggi, con il trasferimento fraudolento di valori", { ...META_231, ...vig("20231010") }));
  const urn25 = "urn:nir:stato:decreto.legislativo:2001-06-08;231~art25octies.1!vig=2022-06-01";
  impostaUrn(urn25, artAkn("25-octies.1", "testo del 2022 sugli strumenti di pagamento diversi dai contanti", { ...META_231, ...vig("20211214", "20231009") }));
  r = await chiama({ nome_codice: "231/2001", articolo: 25, estensione: "octies", decimale: 1, data_vigenza: "2022-06-01" });
  verifica("decimale alla data: versione storica dello stesso articolo accettata",
    !r.errore && r.testo.includes("testo del 2022") && !r.testo.includes("trasferimento fraudolento") && !r.testo.includes(AVVISO) &&
      r.testo.includes("Testo vigente al 01/06/2022: versione in vigore dal 14/12/2021 al 09/10/2023") && r.testo.includes(urn25), corto(r));

  // Decimale senza estensione: per URN Normattiva dà sempre l'articolo base (il 601
  // per il 601.1, anche a una data in cui il 601.1 era in vigore). La richiesta non
  // si fa e il link non si propone: porterebbe all'art. 601. Il copione è il caso
  // della revisione: con un errore temporaneo sulla URN il server faceva 3
  // richieste inutili, proponeva il link all'art. 601 e invitava a riprovare.
  // Il testo di oggi del 601.1 (in vigore dal 16/07/2026) è quello impostato sopra.
  impostaUrn("urn:nir:stato:regio.decreto:1930-10-19;1398:1~art601.1!vig=2020-01-01", R500);
  const urnPrima601 = urnRichieste.length;
  r = await chiama({ nome_codice: "c.p.", articolo: 601, decimale: 1, data_vigenza: "2020-01-01" });
  verifica("601.1 alla data: nessuna richiesta per URN, avviso col motivo, testo di oggi",
    urnRichieste.length === urnPrima601 && !r.errore && r.testo.includes(AVVISO) && r.testo.includes("decimali senza estensione") &&
      r.testo.includes("(Approfittamento della vittima"), `${urnRichieste.length - urnPrima601} URN: ${corto(r)}`);
  verifica("601.1 alla data: nessun link alla URN (porterebbe all'art. 601), nessun invito a riprovare",
    !r.testo.includes("uri-res") && r.testo.includes("normattiva.it (testo multivigente)") && !/riprova/i.test(r.testo), r.testo.slice(0, 900));
  // Testo di oggi vuoto: stesso motivo, sempre senza richieste per URN.
  imposta(k("TEST0039", 4, 0, 1, 20), { status: 200, body: { code: null, message: null, success: true, data: { atto: { titolo: "ATTO DI PROVA", articoloHtml: "<div></div>", ...meta(39) } } } });
  r = await chiama({ codice_redazionale: "TEST0039", data_gu: guDi(39), articolo: 4, decimale: 1, data_vigenza: "2015-01-01" });
  verifica("decimale senza estensione, testo di oggi vuoto, alla data → detto, senza URN né link",
    urnRichieste.length === urnPrima601 && !r.errore && r.testo.includes("Nemmeno la versione vigente al 01/01/2015") && r.testo.includes("decimali senza estensione") && !r.testo.includes("uri-res"),
    `${urnRichieste.length - urnPrima601} URN: ${corto(r)}`);

  // Testo di oggi vuoto: il riscontro si fa sul decimale chiesto (non c'è l'etichetta di oggi).
  imposta(k("TEST0038", 3, 0, 2, 20), { status: 200, body: { code: null, message: null, success: true, data: { atto: { titolo: "ATTO DI PROVA", articoloHtml: "<div></div>", ...meta(38) } } } });
  impostaUrn(urnDi(38, "3bis.1"), artAkn("3-bis", "testo storico del 3-bis", { ...meta(38), ...vig("20120101", "20191231") }));
  r = await chiama({ codice_redazionale: "TEST0038", data_gu: guDi(38), articolo: 3, estensione: "bis", decimale: 1, data_vigenza: "2015-01-01" });
  verifica("testo di oggi vuoto + decimale: il 3-bis per URN NON passa per il 3-bis.1",
    contaUrn(urnDi(38, "3bis.1")) === 1 && !r.errore && r.testo.includes("un altro articolo") && !r.testo.includes("testo storico del 3-bis"), corto(r));

  // --- Ricerche e tipo_atto ------------------------------------------------------

  // tipo_atto minuscolo → LEGGE (prima: "Nessun atto trovato per legge n. 241/1990").
  imposta(k("090G0294", 22, 0), artAkn(22, "diritto di accesso"));
  ricerche.length = 0;
  r = await chiama({ tipo_atto: "legge", numero: 241, anno: 1990, articolo: 22 });
  verifica("tipo_atto 'legge' normalizzato in 'LEGGE'", !r.errore && r.testo.includes("diritto di accesso") && JSON.stringify(ricerche) === '["LEGGE"]', `${JSON.stringify(ricerche)} ${corto(r)}`);

  // D.M. → ripiego su DECRETO, in dettaglio_atto, trova_atto_specifico e ricerca_avanzata.
  imposta(k("14G00067", 4, 0), artAkn(4, "parametri generali"));
  ricerche.length = 0;
  r = await chiama({ tipo_atto: "D.M.", numero: 55, anno: 2014, articolo: 4 });
  verifica("dettaglio_atto: DECRETO MINISTERIALE senza risultati → ripiego su DECRETO",
    !r.errore && r.testo.includes("parametri generali") && JSON.stringify(ricerche) === '["DECRETO MINISTERIALE","DECRETO"]', `${JSON.stringify(ricerche)} ${corto(r)}`);
  for (const [tool, args] of [
    ["trova_atto_specifico", { tipo_atto: "D.M.", numero: 55, anno: 2014 }],
    ["ricerca_avanzata", { tipo_atto: "D.M.", numero_provvedimento: 55, anno_provvedimento: 2014 }],
  ]) {
    ricerche.length = 0;
    r = await chiama(args, tool);
    verifica(`${tool}: D.M. → ripiego su DECRETO, dichiarato`,
      !r.errore && r.testo.includes("14G00067") && r.testo.includes("risultati per «DECRETO»") && JSON.stringify(ricerche) === '["DECRETO MINISTERIALE","DECRETO"]',
      `${JSON.stringify(ricerche)} ${corto(r)}`);
  }

  // Abbreviazioni storiche: R.D.L. = regio decreto-legge; D.Lgt. e D.L.Lgt. = luogotenenziali.
  // (numeri diversi: le ricerche riuscite restano in cache)
  for (const [i, [tipo, attese]] of [
    ["R.D.L.", ["REGIO DECRETO-LEGGE"]],
    ["R.D.Lgs.", ["REGIO DECRETO LEGISLATIVO"]],
    ["D.Lgt.", ["DECRETO LUOGOTENENZIALE", "DECRETO LEGISLATIVO LUOGOTENENZIALE"]],
    ["D.L.Lgt.", ["DECRETO-LEGGE LUOGOTENENZIALE"]],
    ["D.Lgs.Lgt.", ["DECRETO LEGISLATIVO LUOGOTENENZIALE", "DECRETO LUOGOTENENZIALE"]],
  ].entries()) {
    ricerche.length = 0;
    r = await chiama({ tipo_atto: tipo, numero: 151 + i, anno: 1944, articolo: 1 });
    verifica(`tipo_atto '${tipo}' → ${attese.join(" poi ")}`, JSON.stringify(ricerche) === JSON.stringify(attese), JSON.stringify(ricerche));
  }

  // Ricerca fallita (500) → errore temporaneo, non "Nessun atto trovato".
  r = await chiama({ tipo_atto: "LEGGE", numero: 999, anno: 2020, articolo: 1 });
  verifica("ricerca in errore → errore temporaneo, non 'Nessun atto trovato'",
    r.errore && r.testo.includes("Errore temporaneo di Normattiva") && r.testo.includes("la ricerca di") && !r.testo.includes("Nessun atto trovato"), corto(r));
  // Ricerca rifiutata (400) → errore permanente col messaggio dell'API, non "temporaneo".
  r = await chiama({ tipo_atto: "LEGGE", numero: 998, anno: 2020, articolo: 1 });
  verifica("ricerca rifiutata (400) → messaggio dell'API, non 'temporaneo'",
    r.errore && r.testo.includes("Parametri di ricerca non validi") && !r.testo.includes("temporaneo") && !r.testo.includes("Nessun atto trovato"), corto(r));

  // Ricerca semplice: l'errore generico si ritenta; se persiste è un errore, non "nessun atto".
  r = await chiama({ testo: "errore alla prima" }, "ricerca_semplice");
  verifica("ricerca_semplice: errore generico ritentato fino ai risultati",
    !r.errore && r.testo.includes("090G0294") && ricercheSemplici.filter((t) => t === "errore alla prima").length === 2, corto(r));
  r = await chiama({ testo: "normattiva in errore" }, "ricerca_semplice");
  verifica("ricerca_semplice: errore persistente → errore temporaneo, 3 richieste, non 'Nessun atto'",
    r.errore && r.testo.includes("Errore temporaneo di Normattiva") && !r.testo.includes("Nessun atto") &&
      ricercheSemplici.filter((t) => t === "normattiva in errore").length === 3, corto(r));

  // atti_aggiornati: date controllate prima di chiamare Normattiva, e convertite.
  r = await chiama({ data_inizio: "2025/01/01", data_fine: "2025-01-31" }, "atti_aggiornati");
  verifica("atti_aggiornati: data malformata → messaggio sul formato, nessuna richiesta",
    r.errore && r.testo.includes("data non valida") && r.testo.includes("AAAA-MM-GG") && !r.testo.includes("temporaneo") && aggiornati.length === 0, `${aggiornati.length} richieste: ${corto(r)}`);
  r = await chiama({ data_inizio: "1/1/2025", data_fine: "31.01.2025" }, "atti_aggiornati");
  verifica("atti_aggiornati: gg/mm/aaaa convertite, giornate intere",
    !r.errore && r.testo.includes("090G0294") && aggiornati.at(-1)?.dataInizioAggiornamento === "2025-01-01T00:00:00.000Z" &&
      aggiornati.at(-1)?.dataFineAggiornamento === "2025-01-31T23:59:59.999Z", `${JSON.stringify(aggiornati.at(-1))} ${corto(r)}`);
  const primaAgg = aggiornati.length;
  r = await chiama({ data_inizio: "2097-01-01", data_fine: "2096-01-01" }, "atti_aggiornati");
  verifica("atti_aggiornati: errore con messaggio (400) → riportato, una richiesta, non 'temporaneo'",
    r.errore && r.testo.includes("precedente alla data iniziale") && !r.testo.includes("temporaneo") && aggiornati.length - primaAgg === 1, `${aggiornati.length - primaAgg} richieste: ${corto(r)}`);
  r = await chiama({ data_inizio: "2098-01-01", data_fine: "2098-01-31" }, "atti_aggiornati");
  verifica("atti_aggiornati: errore generico persistente → errore temporaneo dopo 3 richieste",
    r.errore && r.testo.includes("Errore temporaneo di Normattiva") && aggiornati.length - primaAgg === 4, `${aggiornati.length - primaAgg} richieste: ${corto(r)}`);

  // --- Vista di default (senza articolo) ---------------------------------------

  // Codice: l'art. 1 ha un falso 404 → ritentato.
  imposta(k(CP, 1, 1), R404, artAllegato(1, "Nessuno può essere punito"));
  r = await chiama({ nome_codice: "codice penale" });
  verifica("intestazione + art. 1 con falso 404 → ritentato", !r.errore && r.testo.includes("Nessuno può essere punito"), corto(r));

  // Atto generico con l'art. 1 sempre in errore: errore temporaneo, mai "Nessun testo".
  imposta(k("TEST0005", 1, 0), R404);
  imposta(k("TEST0005", undefined, 0), attoSenzaTesto);
  r = await chiama({ codice_redazionale: "TEST0005", data_gu: "2020-01-01" });
  verifica("art. 1 sempre in errore → errore temporaneo, non 'Nessun testo'",
    r.errore && r.testo.includes("Errore temporaneo") && !r.testo.includes("Nessun testo"), corto(r));

  // Atto senza l'art. 1 né nel corpo né nell'allegato 1 (404 specifici) → "Nessun testo", legittimo.
  imposta(k("TEST0012", undefined, 0), attoSenzaTesto);
  r = await chiama({ codice_redazionale: "TEST0012", data_gu: "2020-01-01" });
  verifica("art. 1 assente da corpo e allegato 1 → 'Nessun testo di articolo'", !r.errore && r.testo.includes("Nessun testo di articolo disponibile"), corto(r));

  // Un falso 404 sull'art. 2 non trasforma l'atto in "testo unico allegato".
  imposta(k("TEST0006", 1, 0), artAkn(1, "primo articolo del corpo"));
  imposta(k("TEST0006", 2, 0), R404, R404, artAkn(2, "secondo articolo del corpo"));
  imposta(k("TEST0006", 1, 1), artAllegato(1, "primo articolo dell'allegato"));
  r = await chiama({ codice_redazionale: "TEST0006", data_gu: "2020-01-01" });
  verifica("art. 2 in errore → si mostra l'art. 1 del corpo, non l'allegato",
    !r.errore && r.testo.includes("primo articolo del corpo") && !r.testo.includes("testo unico"), corto(r));

  // --- testo_completo -------------------------------------------------------------

  // Falso 404 a metà atto → recuperato; la fine (404 specifico sull'art. 9) è certa.
  for (let n = 1; n <= 8; n++) imposta(k("TEST0001", n, 0), artAkn(n, `testo dell'articolo ${n}`));
  imposta(k("TEST0001", 3, 0), R404, artAkn(3, "testo dell'articolo 3"));
  r = await chiama({ codice_redazionale: "TEST0001", data_gu: "2020-01-01", testo_completo: true });
  let presenti = [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => r.testo.includes(`testo dell'articolo ${n}`)).length;
  verifica("testo_completo: falso 404 sull'art. 3 recuperato, 8 articoli su 8, nessun avviso",
    !r.errore && presenti === 8 && !r.testo.includes("PARZIALE"), `${presenti}/8: ${r.testo.slice(-300)}`);

  // Art. 3 sempre in errore: gli articoli successivi ci sono e il buco è dichiarato.
  for (let n = 1; n <= 8; n++) imposta(k("TEST0013", n, 0), artAkn(n, `testo dell'articolo ${n}`));
  imposta(k("TEST0013", 3, 0), R404);
  r = await chiama({ codice_redazionale: "TEST0013", data_gu: "2020-01-01", testo_completo: true });
  presenti = [1, 2, 4, 5, 6, 7, 8].filter((n) => r.testo.includes(`testo dell'articolo ${n}`)).length;
  verifica("testo_completo: art. 3 sempre in errore → artt. 1-2 e 4-8 presenti, art. 3 dichiarato mancante",
    !r.errore && presenti === 7 && r.testo.includes("PARZIALE") && r.testo.includes("l'art. 3"), `${presenti}/7: ${r.testo.slice(-300)}`);
  verifica("testo_completo: art. 3 ritentato in un secondo giro (8 richieste)", conta(k("TEST0013", 3, 0)) === 8, `${conta(k("TEST0013", 3, 0))} chiamate`);

  // Blocco anti-bot durante la scansione: ci si ferma e si avvisa.
  for (let n = 1; n <= 8; n++) imposta(k("TEST0015", n, 0), artAkn(n, `testo dell'articolo ${n}`));
  imposta(k("TEST0015", 2, 0), R409);
  r = await chiama({ codice_redazionale: "TEST0015", data_gu: "2020-01-01", testo_completo: true });
  verifica("testo_completo: 409 → scansione fermata, PARZIALE, invito ad attendere",
    !r.errore && r.testo.includes("bloccando") && r.testo.includes("PARZIALE") && conta(k("TEST0015", 2, 0)) === 2 && conta(k("TEST0015", 7, 0)) === 0,
    `${conta(k("TEST0015", 2, 0))}/${conta(k("TEST0015", 7, 0))} chiamate: ${r.testo.slice(-300)}`);

  // Normattiva giù: il primo gruppo fallisce per intero → errore, senza insistere sul resto.
  for (let n = 1; n <= 6; n++) imposta(k("TEST0016", n, 0), R404);
  r = await chiama({ codice_redazionale: "TEST0016", data_gu: "2020-01-01", testo_completo: true });
  verifica("testo_completo: tutto in errore → errore temporaneo, scansione fermata al primo gruppo",
    r.errore && r.testo.includes("Errore temporaneo") && conta(k("TEST0016", 7, 0)) === 0, `${conta(k("TEST0016", 7, 0))} chiamate: ${corto(r)}`);

  await client.close();

  // dettaglio-atto ignora dataVigenza: inviarla faceva solo credere che la usasse.
  const conData = richieste.filter((b) => "dataVigenza" in b).length;
  verifica("dettaglio-atto non riceve più dataVigenza", conData === 0, `${conData} richieste con dataVigenza`);

  // --- Log: niente parole cercate dall'utente -------------------------------------
  const conLog = await avvia(porta, {}, true);
  await conLog.chiama({ testo: "pratica Rossiniani in errore" }, "ricerca_semplice");
  await conLog.chiama({ testo_titolo: "eredità Verdelli", testo_ricerca: "Verdelli in errore", tipo_atto: "LEGGE", numero_provvedimento: 999, anno_provvedimento: 2020 }, "ricerca_avanzata");
  const righe = conLog.log();
  verifica("log: i guasti delle ricerche sono registrati, senza le parole cercate",
    righe.includes("/ricerca/semplice") && righe.includes("/ricerca/avanzata") && righe.includes("[omesso]") &&
      !/Rossiniani|Verdelli|eredit/.test(righe), righe.slice(0, 600));
  await conLog.client.close();

  // --- Errore lento (L. 296/2006, art. 1: 500 dopo ~12 s, ogni volta) ---------------
  const lento = await avvia(porta, { NORMATTIVA_LENTO_MS: "100" });
  imposta(k("TEST0296", 1, 0), { lenta: 250 });
  r = await lento.chiama({ codice_redazionale: "TEST0296", data_gu: "2006-12-27", articolo: 1 });
  verifica("500 lento ripetuto → 2 richieste e non 6, niente «riprova tra qualche secondo», link al sito",
    r.errore && conta(k("TEST0296", 1, 0)) === 2 && r.testo.includes("non riesce a fornire questo testo") && !r.testo.includes("Riprova tra qualche secondo") &&
      r.testo.includes("atto.codiceRedazionale=TEST0296"), `${conta(k("TEST0296", 1, 0))} chiamate: ${corto(r)}`);
  imposta(k("TEST0297", 1, 0), { lenta: 250 }, artAkn(1, "testo arrivato al secondo tentativo"));
  r = await lento.chiama({ codice_redazionale: "TEST0297", data_gu: "2006-12-27", articolo: 1 });
  verifica("un solo 500 lento → si ritenta", !r.errore && r.testo.includes("al secondo tentativo"), corto(r));
  await lento.client.close();

  // --- Budget di tempo, con un server dal budget corto (2 s) ---------------------
  const breve = await avvia(porta, { NORMATTIVA_BUDGET_MS: "2000" });
  imposta(k(CC, 2046, 2), SOSPESA);
  r = await breve.chiama({ nome_codice: "codice civile", articolo: 2046 });
  verifica("Normattiva non risponde: articolo → risposta entro il budget, errore temporaneo",
    r.errore && r.ms < 4000 && r.testo.includes("Errore temporaneo"), `${r.ms} ms: ${corto(r)}`);
  r = await breve.chiama({ tipo_atto: "LEGGE", numero: 997, anno: 2020, articolo: 1 });
  verifica("Normattiva non risponde: ricerca → risposta entro il budget", r.errore && r.ms < 4000, `${r.ms} ms: ${corto(r)}`);
  r = await breve.chiama({ testo: "normattiva sospesa" }, "ricerca_semplice");
  verifica("Normattiva non risponde: ricerca_semplice → entro il budget", r.errore && r.ms < 4000 && /Errore temporaneo|Tempo esaurito/.test(r.testo), `${r.ms} ms: ${corto(r)}`);
  r = await breve.chiama({ tipo_atto: "D.M.", numero_provvedimento: 997, anno_provvedimento: 2020 }, "ricerca_avanzata");
  verifica("Normattiva non risponde: ricerca_avanzata (con ripiego) → entro il budget", r.errore && r.ms < 4000, `${r.ms} ms: ${corto(r)}`);
  r = await breve.chiama({ tipo_atto: "D.M.", numero: 997, anno: 2020 }, "trova_atto_specifico");
  verifica("Normattiva non risponde: trova_atto_specifico (con ripiego) → entro il budget", r.errore && r.ms < 4000, `${r.ms} ms: ${corto(r)}`);
  r = await breve.chiama({ data_inizio: "2099-01-01", data_fine: "2099-01-31" }, "atti_aggiornati");
  verifica("Normattiva non risponde: atti_aggiornati → entro il budget", r.errore && r.ms < 4000, `${r.ms} ms: ${corto(r)}`);
  imposta(k("TEST0011", 5, 0), SOSPESA);
  r = await breve.chiama({ codice_redazionale: "TEST0011", data_gu: "2020-01-01", articolo: 5 });
  verifica("Normattiva non risponde: esplorazione delle sezioni → entro il budget, allegati non interrogati",
    r.errore && r.ms < 4000 && perSezione("TEST0011", 5) === "[1,0,0,0]", `${r.ms} ms ${perSezione("TEST0011", 5)}: ${corto(r)}`);
  // Scansione: l'art. 7 non risponde fino allo scadere del budget → non viene spacciato per la fine dell'atto.
  for (let n = 1; n <= 8; n++) imposta(k("TEST0014", n, 0), artAkn(n, `testo dell'articolo ${n}`));
  imposta(k("TEST0014", 7, 0), SOSPESA);
  r = await breve.chiama({ codice_redazionale: "TEST0014", data_gu: "2020-01-01", testo_completo: true });
  presenti = [1, 2, 3, 4, 5, 6, 8].filter((n) => r.testo.includes(`testo dell'articolo ${n}`)).length;
  verifica("testo_completo a budget scaduto: art. 8 presente, art. 7 dichiarato mancante",
    !r.errore && r.ms < 4000 && presenti === 7 && r.testo.includes("PARZIALE") && r.testo.includes("l'art. 7"), `${r.ms} ms, ${presenti}/7: ${r.testo.slice(-300)}`);
  await breve.client.close();

  for (const res of sospese) res.destroy();
  server.closeAllConnections?.();
  server.close();
  if (falliti > 0) {
    console.error(`\n${falliti} verifica/he FALLITE.`);
    process.exit(1);
  }
  console.log("\nTutte le verifiche superate.");
}

main().catch((e) => {
  console.error("Errore fatale del test:", e);
  server.close();
  process.exit(1);
});
