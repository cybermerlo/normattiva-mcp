#!/usr/bin/env node
/**
 * Smoke test end-to-end del server MCP Normattiva.
 *
 * Avvia il server BUILDATO (build/index.js) su stdio e lo interroga con un
 * vero client MCP — lo stesso protocollo usato da Claude — su una "golden
 * suite" di casi noti (articoli di codici negli allegati, estensioni -bis,
 * percorso generico tipo+numero+anno, percorsi d'errore).
 *
 * Serve a due cose:
 *  1. regressioni nel codice (ogni push);
 *  2. drift dell'API Normattiva (esecuzione settimanale in CI): se il
 *     Poligrafico cambia struttura/risposte, questo test se ne accorge
 *     prima degli utenti.
 *
 * Uso: npm run build && npm run smoke
 *      npm run smoke -- decimale vigenza   (solo i casi col nome che contiene
 *      una delle parole: per provare dal vivo con poche chiamate)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const PAUSA_MS = 400; // gentilezza verso l'API pubblica
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Vigenza (vedi la sezione VIGENZA di src/index.ts): con data_vigenza il testo
// deve essere quello vigente alla data oppure, se Normattiva non lo restituisce,
// portare l'avviso esplicito. Mai il testo di oggi spacciato per storico, come
// fino alla 1.5.0 (le tre richieste qui sotto lo mostravano il 16/11/2026).
const AVVISO = (t) => t.includes("TESTO NON VIGENTE ALLA DATA RICHIESTA") || t.includes("VIGENZA NON VERIFICATA");
// Un caso di vigenza passa con l'avviso solo se il testo storico è mancato per
// un guasto passeggero di Normattiva: errore temporaneo, blocco anti-bot, tempo
// esaurito. Gli altri motivi (per URN «un altro articolo», URN non riconosciuta,
// articolo non restituito, versione che non comprende la data...) vogliono dire
// che l'API è cambiata, ed è proprio ciò che questi casi devono scoprire.
const MOTIVO_AVVISO = /non è riuscito \((.{0,200})/s;
const AVVISO_PASSEGGERO = (t) =>
  AVVISO(t) && /^(?:errore temporaneo di Normattiva|richieste bloccate dalla protezione anti-bot|tempo a disposizione esaurito)/.test(MOTIVO_AVVISO.exec(t)?.[1] ?? "");

const CASI = [
  {
    nome: "corpi_normativi (filtro 'civile')",
    tool: "corpi_normativi",
    args: { filtro: "civile" },
    attendi: (t) => t.includes("Codice civile"),
  },
  {
    nome: "art. 2043 c.c. (codice in allegato 2)",
    tool: "dettaglio_atto",
    args: { nome_codice: "codice civile", articolo: 2043 },
    attendi: (t) => t.toLowerCase().includes("risarcire il danno"),
  },
  {
    // Senza le date di vigenza dichiarate da Normattiva il server non può più
    // verificare la versione restituita: se spariscono, va saputo subito.
    nome: "vigenza: Normattiva dichiara la versione (art. 2043 c.c.)",
    tool: "dettaglio_atto",
    args: { nome_codice: "codice civile", articolo: 2043 },
    attendi: (t) => /Testo vigente oggi: versione in vigore dal \d\d\/\d\d\/\d{4}/.test(t),
  },
  {
    // D.Lgs. 139/2024 (GU 02/10/2024, effetto dal 01/01/2025): il comma 1 è
    // abrogato e c'è un comma 4-bis nuovo. Al 2024-01-02 non deve comparire.
    nome: "vigenza: TUS art. 48 al 2024-01-02 senza il D.Lgs. 139/2024",
    tool: "dettaglio_atto",
    args: { nome_codice: "testo unico successioni", articolo: 48, data_vigenza: "2024-01-02" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || (!t.includes("18 SETTEMBRE 2024") && t.includes("Testo vigente al 02/01/2024") && t.includes("Gli ufficiali dello stato civile devono trasmettere")),
  },
  {
    nome: "vigenza: D.P.R. 131/1986 art. 48 al 2024-01-02 senza il D.Lgs. 139/2024",
    tool: "dettaglio_atto",
    args: { nome_codice: "dpr 131", articolo: 48, data_vigenza: "2024-01-02" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || (!t.includes("secondo quanto previsto dal medesimo articolo 46") && t.includes("Testo vigente al 02/01/2024")),
  },
  {
    // Riforma Cartabia (D.Lgs. 10 ottobre 2022, n. 149): al 2022-01-01 i termini erano di novanta giorni.
    nome: "vigenza: c.p.c. art. 163-bis al 2022-01-01, prima della Cartabia",
    tool: "dettaglio_atto",
    args: { nome_codice: "c.p.c.", articolo: 163, estensione: "bis", data_vigenza: "2022-01-01" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || (!t.includes("10 OTTOBRE 2022") && t.includes("novanta giorni") && t.includes("Testo vigente al 01/01/2022")),
  },
  {
    // Art. 183-bis c.p.c. introdotto nel 2014: al 2000 Normattiva risponde «NON ANCORA ESISTENTE O VIGENTE».
    nome: "vigenza: articolo non ancora in vigore alla data (c.p.c. 183-bis al 2000)",
    tool: "dettaglio_atto",
    args: { nome_codice: "c.p.c.", articolo: 183, estensione: "bis", data_vigenza: "2000-01-01" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || t.includes("non era ancora in vigore"),
  },
  {
    nome: "art. 575 c.p. (codice in allegato 1)",
    tool: "dettaglio_atto",
    args: { nome_codice: "codice penale", articolo: 575 },
    attendi: (t) => t.toLowerCase().includes("morte di un uomo"),
  },
  {
    nome: "art. 416-bis c.p. (estensione in allegato)",
    tool: "dettaglio_atto",
    args: { nome_codice: "c.p.", articolo: 416, estensione: "bis" },
    attendi: (t) => t.toLowerCase().includes("tipo mafioso"),
  },
  {
    nome: "art. 32 Cost. (corpo dell'atto)",
    tool: "dettaglio_atto",
    args: { nome_codice: "costituzione", articolo: 32 },
    attendi: (t) => t.toLowerCase().includes("tutela la salute"),
  },
  {
    nome: "art. 50 TUEL (testo unico, flag 0)",
    tool: "dettaglio_atto",
    args: { nome_codice: "tuel", articolo: 50 },
    attendi: (t) => t.toLowerCase().includes("sindaco"),
  },
  {
    nome: "percorso generico: L. 898/1970 art. 5 (divorzio)",
    tool: "dettaglio_atto",
    args: { tipo_atto: "LEGGE", numero: 898, anno: 1970, articolo: 5 },
    attendi: (t) => t.toLowerCase().includes("scioglimento"),
  },
  {
    nome: "errore: articolo inesistente (c.c. 9999)",
    tool: "dettaglio_atto",
    args: { nome_codice: "codice civile", articolo: 9999 },
    erroreAtteso: true,
    attendi: (t) => t.toLowerCase().includes("non trovato"),
  },
  {
    nome: "errore: nome_codice sconosciuto",
    tool: "dettaglio_atto",
    args: { nome_codice: "codice inesistentissimo", articolo: 1 },
    erroreAtteso: true,
    attendi: (t) => t.toLowerCase().includes("non riconosciuto"),
  },
  {
    nome: "errore: estensione non riconosciuta (invito a usare decimale)",
    tool: "dettaglio_atto",
    args: { nome_codice: "TUB", articolo: 114, estensione: "1" },
    erroreAtteso: true,
    attendi: (t) => t.toLowerCase().includes("estensione") && t.includes("decimale=1"),
  },
  // Articoli decimali: campo sottoArticolo1 dell'API (20 = ".1", 30 = ".2").
  {
    nome: "decimale: art. 270-quinquies.1 c.p. (allegato, decimale=1)",
    tool: "dettaglio_atto",
    args: { nome_codice: "c.p.", articolo: 270, estensione: "quinquies", decimale: 1 },
    attendi: (t) => t.includes("Art. 270-quinquies.1") && t.toLowerCase().includes("finanziamento di condotte"),
  },
  {
    nome: "decimale: art. 25-octies.1 D.Lgs. 231/2001 (corpo dell'atto, estensione 'octies.1')",
    tool: "dettaglio_atto",
    args: { nome_codice: "231/2001", articolo: 25, estensione: "octies.1" },
    attendi: (t) => t.includes("Art. 25-octies.1") && t.toLowerCase().includes("strumenti di pagamento diversi dai contanti"),
  },
  {
    // La versione storica di un decimale si chiede con la URN "~art25octies.1":
    // al 2022 il 25-octies.1 non parlava ancora di trasferimento fraudolento di valori.
    nome: "decimale: vigenza del 25-octies.1 D.Lgs. 231/2001 al 2022-06-01 (URN col decimale)",
    tool: "dettaglio_atto",
    args: { nome_codice: "231/2001", articolo: 25, estensione: "octies", decimale: 1, data_vigenza: "2022-06-01" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || (t.includes("Art. 25-octies.1") && t.includes("Testo vigente al 01/06/2022") && !t.toLowerCase().includes("trasferimento fraudolento")),
  },
  {
    // Al 2010 il 270-quinquies (base) c'era già, il 270-quinquies.1 no.
    nome: "decimale: 270-quinquies.1 c.p. al 2010 non ancora in vigore",
    tool: "dettaglio_atto",
    args: { nome_codice: "c.p.", articolo: 270, estensione: "quinquies", decimale: 1, data_vigenza: "2010-01-01" },
    attendi: (t) => AVVISO_PASSEGGERO(t) || (t.includes("non era ancora in vigore") && t.includes("270-quinquies.1")),
  },
  {
    // Articolo oltre il tetto (~37.000 caratteri di testo e ~15.500 di note
    // all'11/12/2026): diviso in parti, la 1 è l'articolo e la 2 le note GU.
    nome: "parti: art. 9 D.Lgs. 47/2026, parte 2 (le note)",
    tool: "dettaglio_atto",
    args: { tipo_atto: "DECRETO LEGISLATIVO", numero: 47, anno: 2026, articolo: 9, parte: 2 },
    attendi: (t) => /parte 2 di \d/.test(t) && t.includes("Note all'art. 9"),
  },
  {
    nome: "parti: art. 9 D.Lgs. 47/2026 con note=false, intero in una parte",
    tool: "dettaglio_atto",
    args: { tipo_atto: "DECRETO LEGISLATIVO", numero: 47, anno: 2026, articolo: 9, note: false },
    attendi: (t) => !/parte \d+ di \d+/.test(t) && t.includes("note=false") && t.includes("2396-novies") && !t.includes("Note all'art. 9"),
  },
  {
    // /ricerca/aggiornati ignora la paginazione e restituisce l'intero periodo:
    // se il taglio lato server sparisce, una finestra di mesi torna a produrre
    // centinaia di migliaia di caratteri e la chiamata fallisce per dimensione.
    nome: "atti_aggiornati: paginazione applicata lato server",
    tool: "atti_aggiornati",
    args: { data_inizio: "2025-01-01", data_fine: "2025-01-31", risultati_per_pagina: 10, pagina: 1 },
    attendi: (t) => {
      const atti = [...t.matchAll(/Codice redazionale: /g)].length;
      const piuPagine = /pagina 1 di (\d+)/.exec(t);
      return atti === 10 && !!piuPagine && Number(piuPagine[1]) > 1;
    },
  },
  {
    // Il corpo della risposta d'errore è l'unica spiegazione utile: un "HTTP 400"
    // nudo non dice cosa correggere. Qui l'API risponde con il codice 1503.
    nome: "errore API: il messaggio di Normattiva viene riportato",
    tool: "atti_aggiornati",
    args: { data_inizio: "2025-06-01", data_fine: "2025-01-01" },
    erroreAtteso: true,
    attendi: (t) => t.toLowerCase().includes("precedente alla data iniziale"),
  },
  {
    nome: "atti_aggiornati: pagina fuori intervallo spiegata",
    tool: "atti_aggiornati",
    args: { data_inizio: "2025-01-01", data_fine: "2025-01-31", risultati_per_pagina: 50, pagina: 99 },
    attendi: (t) => t.toLowerCase().includes("vuota"),
  },
];

// Nessun risultato deve superare il limite di dimensione di un singolo tool
// result: oltre quella soglia il client scarta l'intera risposta e l'utente
// vede un errore opaco invece del contenuto.
const MAX_RISPOSTA_CHAR = Number(process.env.NORMATTIVA_MAX_RISPOSTA_CHAR) || 40_000;
const MARGINE_NOTA = 400; // la nota di troncamento appesa dal server

async function main() {
  const filtri = process.argv.slice(2).map((f) => f.toLowerCase());
  const casi = filtri.length ? CASI.filter((c) => filtri.some((f) => c.nome.toLowerCase().includes(f))) : CASI;
  if (!casi.length) {
    console.error(`Nessun caso corrisponde a: ${filtri.join(", ")}`);
    process.exit(1);
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["build/index.js"],
    stderr: "ignore",
    // Passa l'ambiente completo al server: di default il transport lo filtra,
    // ma in ambienti dietro proxy (HTTPS_PROXY + NODE_USE_ENV_PROXY=1) il
    // server figlio ne ha bisogno per raggiungere l'API.
    env: { ...process.env },
  });
  const client = new Client({ name: "smoke", version: "1.0.0" });
  await client.connect(transport);

  const tools = await client.listTools();
  const nomi = tools.tools.map((t) => t.name);
  console.log(`Tool esposti: ${nomi.join(", ")}`);
  for (const atteso of ["dettaglio_atto", "corpi_normativi", "ricerca_semplice"]) {
    if (!nomi.includes(atteso)) {
      console.error(`FAIL: tool '${atteso}' non esposto`);
      process.exit(1);
    }
  }

  let falliti = 0;
  for (const caso of casi) {
    await sleep(PAUSA_MS);
    const t0 = Date.now();
    let esito = "PASS";
    let dettaglio = "";
    try {
      const res = await client.callTool({ name: caso.tool, arguments: caso.args });
      const testo = (res.content ?? []).map((c) => c.text ?? "").join("\n");
      // Un caso di vigenza che passa solo con l'avviso è corretto ma degradato: va visto nei log.
      if (caso.args?.data_vigenza && AVVISO(testo)) dettaglio = "⚠️ testo storico non restituito: passato con l'avviso";
      const isErr = res.isError === true;
      const attesoErr = caso.erroreAtteso === true;
      if (attesoErr !== isErr) {
        esito = "FAIL";
        dettaglio = `isError=${isErr}, atteso ${attesoErr}: ${testo.slice(0, 160).replace(/\n/g, " ")}…`;
      } else if (testo.length > MAX_RISPOSTA_CHAR + MARGINE_NOTA) {
        esito = "FAIL";
        dettaglio = `risposta di ${testo.length} char: oltre il limite di dimensione di un tool result`;
      } else if (!caso.attendi(testo)) {
        esito = "FAIL";
        // Con un avviso, il motivo dice più dell'intestazione.
        const motivo = AVVISO(testo) ? MOTIVO_AVVISO.exec(testo)?.[1] : undefined;
        dettaglio = motivo
          ? `avviso per un motivo che non è un guasto passeggero: ${motivo.replace(/\s+/g, " ")}…`
          : `contenuto inatteso: ${testo.slice(0, 140).replace(/\n/g, " ")}…`;
      }
    } catch (e) {
      esito = "FAIL";
      dettaglio = String(e).slice(0, 200);
    }
    if (esito === "FAIL") falliti++;
    console.log(`${esito === "PASS" ? "✅" : "❌"} ${caso.nome} (${Date.now() - t0}ms)${dettaglio ? ` — ${dettaglio}` : ""}`);
  }

  // Verifica cache: la seconda richiesta identica deve essere servita in-memory.
  if (!filtri.length) {
    const t0 = Date.now();
    await client.callTool({ name: "dettaglio_atto", arguments: { nome_codice: "codice civile", articolo: 2043 } });
    console.log(`ℹ️  cache: richiesta ripetuta servita in ${Date.now() - t0}ms`);
  }

  await client.close();
  if (falliti > 0) {
    console.error(`\n${falliti} caso/i FALLITI.`);
    process.exit(1);
  }
  console.log(`\nTutti i ${casi.length} casi superati${filtri.length ? ` (su ${CASI.length})` : ""}.`);
}

main().catch((e) => {
  console.error("Errore fatale dello smoke test:", e);
  process.exit(1);
});
